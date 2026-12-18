import { pgTable, uuid, text, timestamp, integer, bigint, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants, users } from './foundations.js';

/**
 * One whole-workspace export (a zip in the tenant's storage under
 * `exports/<id>.zip`). The build runs beside the worker's job loop and proves
 * it is alive through `heartbeat_at`; `attempts` numbers its runs, so a stale
 * run can never overwrite a newer one's result. One queued or running export
 * per workspace (partial unique index).
 */
export const exports = pgTable(
  'exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['queued', 'running', 'ready', 'failed', 'expired'] })
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    progressDone: integer('progress_done').notNull().default(0),
    progressTotal: integer('progress_total').notNull().default(0),
    objectKey: text('object_key'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('exports_one_active_idx').on(t.tenantId).where(sql`${t.status} IN ('queued', 'running')`),
    index('exports_tenant_created_idx').on(t.tenantId, t.createdAt),
  ]
);
