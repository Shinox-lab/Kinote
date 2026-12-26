import { bigint, customType, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants } from './foundations.js';

/** A 64-bit transaction id, as text: it never wraps round and can be larger than a JS number holds. */
const xid8 = customType<{ data: string }>({ dataType: () => 'xid8' });

/**
 * What happened to pages and files, for `kinote_changes`. Written only by the triggers of migration 0065; cleared
 * after 91 days by `prune_document_changes`. Read in (xid, id) order, and only below the oldest running transaction.
 */
export const documentChanges = pgTable(
  'document_changes',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    xid: xid8('xid').notNull().default(sql`pg_current_xact_id()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    documentId: uuid('document_id').notNull(),
    kind: text('kind', { enum: ['page', 'file'] }).notNull(),
    type: text('type', { enum: ['created', 'edited', 'renamed', 'moved', 'deleted', 'restored', 'state_changed'] }).notNull(),
    /** Where it was afterwards; `fromSpaceId` is set when it came from another space. */
    spaceId: uuid('space_id').notNull(),
    fromSpaceId: uuid('from_space_id'),
    versionId: uuid('version_id'),
    /** Null when nobody in particular did it, or `version_contributors` says who. */
    actorType: text('actor_type', { enum: ['user', 'agent', 'connector', 'system'] }),
    actorId: uuid('actor_id'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('document_changes_feed_idx').on(t.tenantId, t.xid, t.id)]
);
