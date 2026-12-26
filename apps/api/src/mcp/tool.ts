import { z, type ZodRawShape } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import { hitLimit, withTenantTx, writeAuditEvent } from '@kinote/db';
import { AppError, type AgentScope } from '@kinote/contracts';
import { estimateTokens, type Actor } from '@kinote/core';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import type { CallToolResult, EmbeddedResource, ImageContent, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { AgentAuth } from '../auth/actor.js';
import { tenantSuspended } from '../usageLimits.js';
import { capResult } from './format.js';
import { ToolError } from './refs.js';
import type { McpDeps } from './route.js';

/** What a tool's `run` gets besides its arguments. */
export interface ToolContext {
  actor: Actor;
  agent: AgentAuth;
  deps: McpDeps;
  log: FastifyBaseLogger;
  /** Records the documents a result shows, for the audit row. */
  touch(pageIds: string[]): void;
  /** Throws the suspension refusal while the workspace is suspended (for a tool whose only some actions write). */
  assertWritable(): Promise<void>;
}

export interface ToolDef<S extends ZodRawShape = ZodRawShape> {
  name: string;
  /** The token scope the tool needs; without it the tool is not listed and a call is refused. */
  scope: AgentScope;
  /** Which per-agent, per-minute limit the call counts against. */
  limit: ToolLimit;
  /** The limit a call counts against when it depends on the arguments (e.g. a read-only action); default `limit`. */
  limitOf?: (rawArgs: unknown) => ToolLimit;
  /** MCP Apps: the panel a tool shows (`ui.resourceUri`) and who may call it (`ui.visibility`); sent as `_meta`. */
  meta?: ToolMeta;
  /** Every call writes: refused while the workspace is suspended. */
  writes?: boolean;
  /** MCP tool annotations, so clients can tell read tools from write tools. Required so every tool states it. */
  annotations: ToolAnnotations;
  description: string;
  input: S;
  /** The shape of `structuredContent`, listed as the tool's `outputSchema`; every non-error result then carries it. */
  output?: ZodRawShape;
  /**
   * The result text, or text plus `structuredContent` (read by an MCP App panel). Throw `ToolError` (or an
   * `AppError`) for a refusal the agent should read.
   */
  run(args: z.infer<z.ZodObject<S>>, ctx: ToolContext): Promise<ToolOutput>;
}

/** MCP `annotations`: every Kinote tool acts only on this workspace, so `openWorldHint` is always false. */
export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint: false;
}
export type ToolLimit = 'search' | 'ask' | 'capture' | 'edit' | 'upload' | 'sync';
export interface ToolMeta {
  ui?: { resourceUri?: string; visibility?: Array<'model' | 'app'> };
}
/**
 * A tool's result: text, or text plus `structuredContent` and extra content parts (an image the model sees,
 * an embedded text or blob resource). The text part is always first; only it is capped.
 */
export type ToolOutput =
  | string
  | {
      text: string;
      structured?: Record<string, unknown>;
      content?: Array<ImageContent | EmbeddedResource>;
      /** Leaves this call out of the tool log: for a poll that found nothing. */
      unlogged?: boolean;
    };

/** Declares a tool (typing only: the route lists and calls it). */
export function defineTool<S extends ZodRawShape>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

const ARG_AUDIT_CHARS = 500;
/** `kinote_capture` and `kinote_capture_action` calls a minute per agent: each capture runs a routing job on the workspace's model. */
export const MCP_CAPTURE_PER_MINUTE = 10;
/** `kinote_edit` calls a minute per agent: no model call, so more than capture. */
export const MCP_EDIT_PER_MINUTE = 30;
/** File-panel upload calls (begin, chunk, cancel) a minute per agent: a 50 MB file is 50 one-MiB chunks. */
export const MCP_UPLOAD_PER_MINUTE = 120;
/** Exact reads and looks at the changes feed a minute per agent, for a program that keeps its own copy: apart from search, so neither starves the other. */
export const MCP_SYNC_PER_MINUTE = 60;
const SUSPENDED = 'This workspace is suspended for billing; it is read-only until the plan is renewed.';
const MINUTE_MS = 60_000;

/** The `tools/list` entries this token may see. */
export function listTools(tools: readonly ToolDef[], agent: AgentAuth): Tool[] {
  return tools
    .filter((t) => agent.scopes.includes(t.scope))
    .map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: toJsonSchemaCompat(z.object(t.input), { strictUnions: true, pipeStrategy: 'input' }) as Tool['inputSchema'],
      ...(t.output
        ? { outputSchema: toJsonSchemaCompat(z.object(t.output), { strictUnions: true, pipeStrategy: 'output' }) as Tool['outputSchema'] }
        : {}),
      annotations: { ...t.annotations },
      ...(t.meta ? { _meta: { ...t.meta } } : {}),
    }));
}

function cutArgs(args: unknown): unknown {
  if (typeof args === 'string') return args.slice(0, ARG_AUDIT_CHARS);
  if (Array.isArray(args)) return args.map(cutArgs);
  if (args && typeof args === 'object') {
    return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, cutArgs(v)]));
  }
  return args;
}

/** Tools whose arguments are what a person asked. */
const QUESTION_TOOLS = new Set(['kinote_search', 'kinote_ask']);

/**
 * What the tool log keeps of a call. A partner's clients are asked things like "is this safe while pregnant?", so
 * for them the question is left out: of search and Ask only the settings that cannot hold it stay, and a call to a
 * tool that does not exist (a misspelt search, say) keeps no text at all. Refusals often quote what was sent.
 */
export function logged(
  tools: readonly ToolDef[],
  name: string,
  args: unknown,
  error: string | null,
  partnerAccount: boolean
): { tool: string; args: unknown; error: string | null } {
  const known = tools.some((t) => t.name === name);
  if (!partnerAccount || (known && !QUESTION_TOOLS.has(name))) return { tool: name.slice(0, 100), args: cutArgs(args), error };
  const refused = error === null ? null : 'Refused. What was sent is not stored for this account.';
  if (!known) return { tool: 'unknown', args: {}, error: refused };
  const { find, limit } = (args && typeof args === 'object' ? args : {}) as { find?: unknown; limit?: unknown };
  return {
    tool: name,
    args: { ...(find === 'passages' || find === 'pages' ? { find } : {}), ...(typeof limit === 'number' ? { limit } : {}) },
    error: refused,
  };
}

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

/**
 * Runs one `tools/call`: refuses a tool the token's scopes do not cover, counts the per-agent rate limit,
 * validates the arguments, runs the tool in a usage scope, caps the result, turns refusals into `isError`
 * text, and writes one `mcp.tool_call` audit row unless the tool leaves it out (a failed audit write is logged,
 * never fails the call).
 */
export async function callTool(
  tools: readonly ToolDef[],
  ctx: Omit<ToolContext, 'touch' | 'assertWritable'>,
  name: string,
  rawArgs: unknown
): Promise<CallToolResult> {
  const { actor, agent, log } = ctx;
  const pages = new Set<string>();
  const { result, error, unlogged } = await runCall(tools, ctx, name, rawArgs, pages);
  if (unlogged) return result;

  const resultText = (result.content[0] as { text: string }).text;
  const kept = logged(tools, name, rawArgs ?? {}, error, agent.partnerAccount);
  try {
    await withTenantTx(actor.tenantId, (tx) =>
      writeAuditEvent(tx, {
        tenantId: actor.tenantId,
        type: 'mcp.tool_call',
        actorType: 'agent',
        actorId: agent.agentId,
        subjectType: 'agent',
        subjectId: agent.agentId,
        payload: {
          tool: kept.tool,
          args: kept.args,
          tokenId: agent.tokenId,
          pages: [...pages],
          resultTokens: estimateTokens(resultText),
          error: kept.error,
        },
      })
    );
  } catch (err) {
    log.error({ err, tool: kept.tool }, 'mcp audit write failed');
  }
  return result;
}

/** The call itself, refusals included; `error` is the refusal text the agent sees, or null. */
async function runCall(
  tools: readonly ToolDef[],
  ctx: Omit<ToolContext, 'touch' | 'assertWritable'>,
  name: string,
  rawArgs: unknown,
  pages: Set<string>
): Promise<{ result: CallToolResult; error: string | null; unlogged?: boolean }> {
  const { actor, agent, deps, log } = ctx;
  const refuse = (error: string, structured?: Record<string, unknown>) => ({
    result: { ...text(error, true), ...(structured ? { structuredContent: structured } : {}) },
    error,
  });
  const tool = tools.find((t) => t.name === name);
  if (!tool) return refuse(`No tool named ${name.slice(0, 100)}. Call tools/list to see the tools this token can use.`);
  if (!agent.scopes.includes(tool.scope)) {
    return refuse(`This token cannot use ${tool.name}. Ask a workspace admin for a token with the "${tool.scope}" scope.`);
  }

  const limit = tool.limitOf?.(rawArgs) ?? tool.limit;
  const max =
    limit === 'ask'
      ? deps.limits.askPerMinute
      : limit === 'capture'
        ? MCP_CAPTURE_PER_MINUTE
        : limit === 'edit'
          ? MCP_EDIT_PER_MINUTE
          : limit === 'upload'
            ? MCP_UPLOAD_PER_MINUTE
            : limit === 'sync'
              ? MCP_SYNC_PER_MINUTE
              : deps.limits.searchPerMinute;
  try {
    const verdict = await hitLimit(`limit:mcp-${limit}:${actor.tenantId}:${agent.agentId}`, max, MINUTE_MS);
    if (!verdict.allowed) {
      return refuse(`Too many ${tool.name} calls. Try again in ${Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))} seconds.`);
    }
  } catch (err) {
    log.error({ err }, `rate limit mcp-${limit} unavailable; call allowed`);
  }

  const parsed = z.object(tool.input).safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ');
    return refuse(`Invalid arguments for ${tool.name}: ${issues}.`);
  }
  const assertWritable = async () => {
    if (await tenantSuspended(actor.tenantId, log)) throw new ToolError(SUSPENDED);
  };
  try {
    if (tool.writes) await assertWritable();
    const out = await deps.meter(tool.limit === 'ask' ? 'ask' : 'index', actor, () =>
      tool.run(parsed.data, { ...ctx, touch: (ids) => ids.forEach((id) => pages.add(id)), assertWritable })
    );
    if (typeof out === 'string') return { result: text(capResult(out)), error: null };
    return {
      result: {
        content: [{ type: 'text', text: capResult(out.text) }, ...(out.content ?? [])],
        ...(out.structured ? { structuredContent: out.structured } : {}),
      },
      error: null,
      unlogged: out.unlogged,
    };
  } catch (err) {
    if (err instanceof ToolError) return refuse(err.message, err.structured);
    if (err instanceof AppError) return refuse(err.message);
    log.error({ err, tool: tool.name }, 'mcp tool failed');
    return refuse('Something went wrong on the server. Try again in a moment.');
  }
}
