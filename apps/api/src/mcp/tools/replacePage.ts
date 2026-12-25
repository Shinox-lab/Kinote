import { z } from 'zod';
import { withTenantTx, writeAuditEvent } from '@kinote/db';
import { AppError, MAX_PAGE_PARTS } from '@kinote/contracts';
import { capturesAlwaysReviewed, pageBlocksMarkdown, planPageReplace, requireDocumentRole, takePageSnapshot, withoutDrawingText } from '@kinote/core';
import { documentName, type BlockLike } from '@kinote/shared';
import { settlePage, type SettledPage } from '../../pages/settle.js';
import { resolvePageRef, ToolError } from '../refs.js';
import { OUTPUT, pageState, reviewMarker, reviewRef } from '../results.js';
import { defineTool } from '../tool.js';

const FILE_REFUSED = 'kinote_replace_page changes pages. For a file use kinote_replace.';
const NO_TEXT = 'The Markdown has no text. To remove the page use kinote_delete.';
export const PAGE_DELETED = 'The page is deleted. Restore it first with kinote_restore.';
const NO_ACCESS = 'no edit access: a person can change this page';
const TOO_LARGE = 'The new text is too large to write in one go. Split it over sub-pages.';
export const BUSY = 'Someone is changing this page right now; nothing was done. Try again in a moment.';
/** What one internal call to the live page may carry; the collab server takes 8 MB. */
const MAX_PARTS_BYTES = 7_500_000;
/** How often the page may move between the check and the write before the call gives up. */
export const ATTEMPTS = 3;

/** The refusal when a page is not at the version a call was made from, with its current text. */
export async function versionConflict(page: SettledPage, base: number | null, todo: string): Promise<ToolError> {
  const version = page.latest?.number ?? null;
  return new ToolError(`The page changed: it is at version ${version ?? 'none'}, not ${base ?? 'none'}. ${todo} with base_version ${version ?? 'null'}.`, {
    page_id: page.doc.id,
    error: 'version_conflict',
    current: { version, title: page.title, markdown: await pageBlocksMarkdown(page.blocks) },
  });
}

export const replacePageTool = defineTool({
  name: 'kinote_replace_page',
  annotations: { title: 'Replace a page’s text', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  scope: 'edit',
  limit: 'edit',
  writes: true,
  description:
    'Replace a whole page with new Markdown, for a program that keeps its own copy or a full rewrite; for small fixes use kinote_edit. First read the page with kinote_read level "markdown", then send its version as base_version. If the page changed since, nothing is written and the result has error "version_conflict" and the current text: merge, then send again with the new version. Blocks whose text did not change keep their formatting and comments. Keep the markdown this returns: it is the text as Kinote writes it. The same text again is "unchanged", so a retry is safe.',
  input: {
    page_id: z.string().min(1).max(64),
    base_version: z.number().int().min(1).nullable().describe('The version you read; null for a page that has none yet'),
    title: z.string().trim().min(1).max(200).optional().describe('Leave it out to keep the title'),
    markdown: z.string().max(1_000_000).describe('The whole page, without its title'),
  },
  output: OUTPUT.replacePage,
  async run(args, ctx) {
    const { actor, agent, deps } = ctx;
    const { collab } = deps;
    if (!collab) throw new AppError('internal_error');
    const { tenantId } = actor;
    const doc = await withTenantTx(tenantId, async (tx) => {
      const found = await resolvePageRef(tx, actor, args.page_id).catch(async (err) => {
        const archived = err instanceof ToolError ? await resolvePageRef(tx, actor, args.page_id, { archived: true }).catch(() => null) : null;
        throw archived?.kind === 'page' ? new ToolError(PAGE_DELETED) : err;
      });
      if (found.kind === 'file') throw new ToolError(FILE_REFUSED);
      await requireDocumentRole(tx, actor, found, 'editor').catch((err) => {
        throw err instanceof AppError ? new ToolError(NO_ACCESS) : err;
      });
      return found;
    });
    ctx.touch([doc.id]);

    for (let attempt = 1; ; attempt++) {
      const page = await settlePage(collab, tenantId, doc.id);
      if (page.doc.archivedAt) throw new ToolError(PAGE_DELETED);
      const version = page.latest?.number ?? null;
      const title = args.title ?? page.title;
      const plan = await planPageReplace(page.blocks, args.markdown);
      if (plan.markdown === '') throw new ToolError(NO_TEXT);

      // Before the version check: a retry of a call that did go through is told so, not that it conflicts with itself.
      if (plan.unchanged && title === page.title) {
        const held = page.latest?.status === 'pending_review' ? page.latest.id : null;
        return {
          text: `"${title}" already has this text (version ${version ?? 'none'}); nothing was written.${held ? ` It is ${reviewMarker(held)}.` : ''}`,
          structured: { page_id: doc.id, result: 'unchanged', title, version, state: pageState(page.latest?.status), markdown: plan.markdown, ...reviewRef(ctx, held) },
        };
      }
      if (args.base_version !== version) {
        throw await versionConflict(page, args.base_version, 'Nothing was written. Read it with kinote_read level "markdown", merge the changes, and send again');
      }
      if (plan.parts.length > MAX_PAGE_PARTS || Buffer.byteLength(JSON.stringify(plan.parts)) > MAX_PARTS_BYTES) throw new ToolError(TOO_LARGE);

      try {
        await collab.replacePage({ tenantId, pageId: doc.id, agentId: agent.agentId, title, expected: page.fingerprint, parts: plan.parts as never });
      } catch (err) {
        // Someone typed after the page was read: nothing was applied. Look again: their text is a new version now.
        if (!(err instanceof AppError) || (err.code !== 'block_changed' && err.code !== 'block_not_found')) throw err;
        if (attempt === ATTEMPTS) throw new ToolError(BUSY);
        continue;
      }

      await collab.flush(documentName(tenantId, doc.id));
      const forceReview = await withTenantTx(tenantId, (tx) => capturesAlwaysReviewed(tx, { tenantId, type: 'agent', id: agent.agentId }));
      const saved = await takePageSnapshot({ tenantId, pageId: doc.id, reason: 'agent', actorType: 'agent', actorId: agent.agentId, manual: false, forceReview });
      if (!saved) throw new ToolError(PAGE_DELETED);
      await withTenantTx(tenantId, async (tx) => {
        const event = { tenantId, actorType: 'agent' as const, actorId: agent.agentId, subjectType: 'page', subjectId: doc.id };
        if (title !== page.title) await writeAuditEvent(tx, { ...event, type: 'page.renamed', payload: { previousTitle: page.title, title } });
        await writeAuditEvent(tx, { ...event, type: 'agent.edit', payload: { replaced: true, versionId: saved.id } });
      });
      const held = saved.status === 'pending_review' ? saved.id : null;
      return {
        text: `Replaced "${saved.title}": version ${saved.number}, ${held ? reviewMarker(held) : 'indexing'}.`,
        structured: {
          page_id: doc.id,
          result: 'replaced',
          title: saved.title,
          version: saved.number,
          state: pageState(saved.status),
          // The version's own text: if someone typed while it was made, it has theirs too.
          // (A drawing's words are in a version's Markdown but not in the page's.)
          markdown: saved.drawings ? await pageBlocksMarkdown(withoutDrawingText(saved.blocks as BlockLike[])) : (saved.markdown ?? ''),
          ...reviewRef(ctx, held),
        },
      };
    }
  },
});
