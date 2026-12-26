import { z } from 'zod';
import { withTenantTx } from '@kinote/db';
import { CHANGES_KEPT_DAYS, isChangesCursor, readChanges, type ChangesCursor, type DocumentChange } from '../../pages/changes.js';
import { dataBlock, decodeCursor, encodeCursor, MAX_RESULT_TOKENS, shortId } from '../format.js';
import { namedSpaces, ToolError } from '../refs.js';
import { OUTPUT, pageState } from '../results.js';
import { defineTool } from '../tool.js';

const MAX_CHANGES = 200;
const BAD_CURSOR = 'This is not a kinote_changes cursor. Send next_cursor exactly as it came, or null to start again.';
const EXPIRED = `This cursor can no longer be followed: it is over ${CHANGES_KEPT_DAYS} days old, or the spaces this key can read have changed. Call again with cursor null: that lists everything as it is now.`;

function entry(c: DocumentChange) {
  return {
    type: c.type,
    kind: c.kind,
    page_id: c.documentId,
    title: c.title,
    parent_id: c.parentId,
    folder: c.folderId,
    version: c.version,
    state: c.gone ? ('deleted' as const) : pageState(c.status),
    error: c.error,
    at: c.at.toISOString(),
    by: c.by,
  };
}

export const changesTool = defineTool({
  name: 'kinote_changes',
  annotations: { title: 'What changed', readOnlyHint: true, openWorldHint: false },
  scope: 'read',
  limit: 'sync',
  description: 'For a program that keeps a copy: pages and files changed since cursor (null: list all). Keep next_cursor for the next call.',
  input: {
    cursor: z.string().max(500).nullable().optional(),
    limit: z.number().int().min(1).max(MAX_CHANGES).optional(),
  },
  output: OUTPUT.changes,
  async run(args, ctx) {
    let cursor: ChangesCursor | null = null;
    if (args.cursor != null) {
      const given = decodeCursor<ChangesCursor>(args.cursor);
      if (!isChangesCursor(given)) throw new ToolError(BAD_CURSOR);
      cursor = given;
    }
    const { tenantId } = ctx.actor;
    const read = await withTenantTx(tenantId, async (tx) =>
      readChanges(tx, { tenantId, agentId: ctx.agent.agentId, spaceIds: (await namedSpaces(tx, ctx.actor)).map((s) => s.id), cursor, limit: args.limit ?? 100 })
    );
    if (!read) throw new ToolError(EXPIRED, { error: 'cursor_expired' });

    const changes = read.changes.map(entry);
    ctx.touch([...new Set(changes.map((c) => c.page_id))]);
    const structured = { changes, next_cursor: encodeCursor(read.next), has_more: read.hasMore };
    const foot = `next_cursor: ${structured.next_cursor}${read.hasMore ? ' (more to read now)' : ''}`;
    // Nothing new is what most calls find: a log row for each would bury the rest of the log.
    if (changes.length === 0) return { text: `Nothing changed.\n${foot}`, structured, unlogged: true };
    const lines = changes.map((c) => `- ${c.type} ${c.title ?? '(not visible)'} (${shortId(c.page_id)})${c.kind === 'file' ? ' [file]' : ''} v${c.version ?? '-'} ${c.state}, by ${c.by}, ${c.at}`);
    const room = MAX_RESULT_TOKENS * 4 - foot.length - 200;
    let used = 0;
    const shown = lines.filter((l) => (used += l.length + 1) <= room);
    const cut = lines.length - shown.length;
    return { text: `${dataBlock('changes', shown.join('\n'))}\n${cut > 0 ? `${cut} more are in structuredContent.changes.\n` : ''}${foot}`, structured };
  },
});
