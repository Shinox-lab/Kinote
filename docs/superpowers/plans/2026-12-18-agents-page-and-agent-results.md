# Agents page, agent results and whoami — implementation plan

> For agentic workers: use superpowers:subagent-driven-development or superpowers:executing-plans, task by task. Steps use `- [ ]`.

**Goal:** Make the Agents page show what an agent can do, what holds its changes and what went wrong. Give the booking app fields instead of sentences, a whoami call and a one-paste connection text.
**Architecture:** Counts and refusals are worked out from records Kinote already keeps, plus four new columns on each key. Stop and undo becomes a plan (the preview) followed by applying that plan. MCP tools gain a declared `outputSchema` and `structuredContent`; their text stays the same.
**Tech stack:** Fastify, Drizzle and Postgres, Zod contracts, React with TanStack Query, the MCP SDK, Vitest, Playwright.
**Spec:** `docs/superpowers/specs/2026-12-18-agents-page-and-agent-results-design.md`
**Branch:** `feat/agents-page` from main; land it through a pull request (main is protected).

## Global constraints
- Never change the `agents.always_review` column default. Only `POST /api/v1/agents` sends `always_review: false`.
- A refused key still gets the same 401. Recording the refusal never fails or slows the response.
- Existing tool text is unchanged, except the marker `waiting for review (review <8 chars>)` whenever a change is held.
- Stop and undo never overwrites a person's later change. What it puts back skips review.
- `kinote_restore` and a person's restore from the page keep today's rule: the page comes back withdrawn.
- "Today" in the UI means the last 24 hours. The day counter on a key resets at UTC midnight.

## Review focus (each has a test in its task)
- A booking-app style edit (delete the old page, create a new one), then Stop and undo: the new page is archived and the old one comes back searchable (Task 5).
- A bot looping on an expired key: one row updated each time, the count resets the next day, no audit rows written (Task 2).
- Stop and undo run twice, or after a person edits a page: the second run's preview shows zero, and the person's page is counted as kept (Task 5).
- An agent with no grants or no active key: the summary line says "No active key" and nothing crashes (Tasks 3, 9).
- A `kinote_edit` where every edit is refused: `isError` text with no structured part, which still satisfies `outputSchema` (Task 6).

---

### Task 1: Schema — refusal columns and a withdrawn suggestion status
- Files: `packages/db/migrations/0060_agent_refusals.sql`, `packages/db/src/schema/foundations.ts`, `packages/db/src/schema/routing.ts`
- Produces: `agentTokens.lastRefusedAt`, `lastRefusedReason` (`'expired'|'revoked'|'agent_disabled'|'owner_left'`), `refusedDay` (date), `refusedCount` (int, default 0); a suggestions status value `'withdrawn'` (any check constraint updated too).
- [ ] Write the migration and schema changes; `pnpm db:migrate` on the local stack applies them cleanly.
- [ ] `pnpm typecheck` passes. Commit.

### Task 2: Record refusals at sign-in
- Files: `apps/api/src/auth/actor.ts` (`agentActorWhere`), new `apps/api/src/auth/refusals.ts`; test `apps/api/test/agentRefusals.test.ts`
- Produces: `recordRefusal(tenantId, tokenId, reason, now): Promise<void>`. It never throws; failures are logged.
- [ ] Failing tests: an expired, a revoked, a disabled-agent and an owner-left token each give a 401 and set the matching reason. Two refusals on one day give `refusedCount === 2`, and one the next day gives 1. A sign-in key whose access token expired but whose refresh token hasn't records nothing. A failed write still returns the 401.
- [ ] Implement it: a single UPDATE in its own transaction, after the 401 is decided. Tests pass. Commit.

### Task 3: Agent status in the agent list
- Files: new `apps/api/src/routes/agentStatus.ts`, `apps/api/src/routes/agents.ts` (`viewAgents`, `createAgent`), `packages/contracts/src/index.ts`; test `apps/api/test/agentStatus.test.ts`
- Produces on `AgentSchema`: `waiting {versions, suggestions, captures, total}`; `refusals {last24h, recent[≤5] {at, source:'sign_in'|'tool', tool, reason}}`; `review[] {spaceId, spaceName, spaceRequiresReview, changesWait}`. On `AgentTokenSchema`: `lastRefusedAt`, `lastRefusedReason`.
- Produces: `agentStatuses(tx, tenantId, agentIds): Promise<Map<string, AgentStatus>>`, batched so the list stays one request.
- [ ] Failing tests:
  - `waiting` counts versions the agent wrote and held versions from its captures (through `capture_changes.version_id`).
  - Open suggestions are counted, and captures waiting on a routing question are not.
  - `refusals` merges `mcp.tool_call` errors from the last 24 hours with the key's sign-in refusal. Its `reason` is the first line of the refusal text, cut to 120 characters.
  - `changesWait` is true for each of the three combinations of space review and agent review.
  - `POST /agents` creates the agent with `alwaysReview === false`, and the OAuth exchange still creates one with `true`.
- [ ] Implement it. Tests pass. Commit.

### Task 4: Reviews queue — standalone suggestions and an agent filter
- Files: `apps/api/src/routes/reviews.ts` (`listReviewQueue`), contracts; test `apps/api/test/reviews.test.ts`
- Produces: `GET /api/v1/reviews?agent=<id>`. Queue items gain `kind: 'version' | 'suggestion'`. A suggestion item carries `{suggestion, document}` and appears only when the page has no held version.
- [ ] Failing tests:
  - A delete request on a page with nothing held is listed.
  - The `agent` filter keeps only that agent's versions, held versions from its captures, and its suggestions.
  - The filtered list's length equals that agent's `waiting.total` from Task 3.
- [ ] Implement it. Tests pass. Commit.

### Task 5: Stop and undo — plan, preview and apply
- Files: new `apps/api/src/routes/agentUndo.ts`, `apps/api/src/routes/agents.ts` (`stopAgent`, new route), `apps/api/src/routes/pages.ts` (new `restorePageAsWas`), contracts; test `apps/api/test/agentStop.test.ts`
- Produces:
  - `planAgentUndo(actor, agentId, since): Promise<UndoPlan>`, where `UndoPlan` holds counts and ids for each kind: captures, created, edited, deleted, moved, restored, suggestions, heldVersions, kept, filesNotUndone `[{id, title}]`.
  - `applyAgentUndo(actor, plan, collab)`.
  - `GET /api/v1/agents/:id/stop-preview?since=`.
  - `StopAgentResponse` grows to the same counts.
- Produces: `restorePageAsWas(actor, pageId, versionId, { reason: 'agent_undo' })`. It puts that version back with its earlier status and skips review. Audit rows name the admin with `via: 'stop_and_undo'`.
- [ ] Failing tests, one for each row of the spec's table:
  - Created pages are archived, children before parents.
  - Edits go back to the version from before T, and that version's `indexed` status returns with no review.
  - Deleted pages come back searchable, or waiting if they were waiting.
  - Moves are moved back and its restores are archived again.
  - Its suggestions and held versions are withdrawn.
  - Replaced files are listed and left alone.
  - Each "kept when" rule holds, and the preview's counts equal the apply's counts.
  - The delete-then-create case from Review focus.
  - A second run's preview shows zero.
- [ ] Implement the plan first, then apply it by reusing `undoCapture`, `archivePageTx`, `movePage` and `restorePageAsWas`. Tests pass. Commit.

### Task 6: Structured results on the page tools
- Files: `apps/api/src/mcp/tool.ts` (`ToolDef.output?: ZodRawShape`), `apps/api/src/mcp/route.ts` (list `outputSchema`), new `apps/api/src/mcp/results.ts`, and the tools `tree.ts`, `edit.ts`, `delete.ts`, `read.ts`, `replace.ts`; tests `mcpTree`, `mcpEdit`, `mcpDelete`, `mcpRead`, `mcpReplace`, `mcpAnnotations`
- Produces: `pageState(status | null): 'waiting_for_review'|'indexing'|'searchable'|'rejected'|'withdrawn'|'failed'|'stored'|'draft'`; `reviewRef(ctx, {versionId?|suggestionId?}): { review_id, review_url }`; `reviewMarker(id): string`.
- [ ] Failing tests:
  - Each tool's structured result matches the spec's shape and passes validation against its listed `outputSchema`.
  - The text contains `waiting for review (review ` exactly when `review_id` is set, including for create, delete requests and replace.
  - `kinote_restore` gives `state: 'withdrawn'`.
  - Every paginated part of a read carries the page object.
  - Check first whether the SDK version passes `outputSchema` through, and record the result in the commit message.
- [ ] Implement it. Tests pass. Commit.

### Task 7: `kinote_whoami`
- Files: new `apps/api/src/mcp/tools/whoami.ts`, `apps/api/src/mcp/tools/index.ts` (READ_TOOLS), `apps/api/src/mcp/instructions.ts`; test `apps/api/test/mcpWhoami.test.ts`
- Consumes: the review-per-space logic and `waiting.total` from Task 3.
- [ ] Failing tests:
  - A plain key returns `refresh_expires_at: null`, and a sign-in key returns both expiry dates.
  - `spaces[].can` is the role intersected with the key's abilities.
  - `review_cause` covers space, agent, both and null.
  - The tool is listed with the read scope and is read-only.
- [ ] Implement it. Tests pass. Commit.

### Task 8: The connection text and its documentation
- Files: new `apps/web/src/lib/connectionText.ts`, `apps/web/src/components/AgentTokenModal.tsx`, new `docs/agent-results.md` (the structured shapes, the review marker, the connection text format); test `apps/web/test/connectionText.test.ts`
- Produces: `encodeConnectionText({address, key, workspace, spaces, expiresAt}): string`, with the `kinote-connect:v1:` prefix and unpadded base64url JSON; `decodeConnectionText(s)` (used by tests only).
- [ ] Failing tests: the text round-trips, contains no `=` padding, and reads `expires_at: null` for a key that never expires.
- [ ] Implement it. The dialog leads with the connection text and its copy button, followed by today's command, address and key. Tests pass. Commit.

### Task 9: The Agents page rework
- Files: `apps/web/src/routes/admin/agents.tsx` split into `apps/web/src/routes/admin/agents/` (`AgentsPage`, `AgentRow`, `AgentPanel`, `ReviewSection`, `StopAgent`); `apps/web/src/lib/agents.ts`; test `apps/web/test/agents.test.ts`
- Produces in `lib/agents.ts`:
  - `summaryLines(agent): string[]`
  - `reviewCause(r): 'space'|'agent'|'both'|null`
  - `rowStatus(agent, now)`, giving the waiting, refused and expiry parts in that order of priority
  - `spaceAbilities(agent, spaceId): AgentScope[]`, the combined abilities of its active keys
  - `stopConfirmText(name, plan)`
- [ ] Failing tests:
  - The summary line covers all four space/agent combinations, and an agent with no key or no grants.
  - The row hides the waiting count at zero, and the expiry warning shows only when there is nothing else to show.
  - The Stop and undo text matches the spec's copy, including the warning that the bot will find nothing, and the button reads "Stop and delete 17 pages".
  - The switch label and hint match the spec word for word.
- [ ] Build the sections in the spec's order, and fetch the preview when a time is chosen. Tests pass. Commit.

### Task 10: The Reviews page — agent filter and suggestion items
- Files: `apps/web/src/routes/reviews.tsx`, `apps/web/src/router.tsx` (the `agent` search parameter); test `apps/web/test/review.test.ts`
- [ ] Failing tests: the bar reads "Showing changes from <name> · Show all", and a delete-request item shows the agent and reason with Delete and Keep buttons.
- [ ] Implement it. Tests pass. Commit.

### Task 11: End to end, ABC Clinic case
- Files: `e2e/agents-review.spec.ts`
- [ ] An agent with Always review on creates three pages. Its row shows "3 changes waiting for review". View opens the filtered Reviews page with three items. Turning Always review off changes the summary line.
- [ ] Run `pnpm test`, `pnpm typecheck` and the e2e spec. Open the pull request.
