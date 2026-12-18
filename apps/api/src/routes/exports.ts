import type { Readable } from 'node:stream';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { withTenantTx, exports, users, tenants, enqueueJob, writeAuditEvent, type DbTransaction } from '@kinote/db';
import { AppError, type ExportView } from '@kinote/contracts';
import type { Actor } from '@kinote/core';
import type { ObjectStorage } from '@kinote/shared';
import { requireTenantAdmin } from './admin.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How many exports the console lists. */
const LIST_LIMIT = 10;

type ExportRow = typeof exports.$inferSelect;

/** The console's view of an export: a ready export past its link reads as expired before the expiry job runs. */
function viewOf(row: ExportRow, requesterName: string, now: Date): ExportView {
  const lapsed = row.status === 'ready' && row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime();
  return {
    id: row.id,
    status: lapsed ? 'expired' : row.status,
    requested_by: { id: row.requestedBy, name: requesterName },
    progress: { done: row.progressDone, total: row.progressTotal },
    size_bytes: lapsed ? null : row.sizeBytes,
    error: row.error,
    created_at: row.createdAt.toISOString(),
    finished_at: row.finishedAt?.toISOString() ?? null,
    expires_at: row.expiresAt?.toISOString() ?? null,
  };
}

async function withRequester(tx: DbTransaction, rows: ExportRow[], now: Date): Promise<ExportView[]> {
  if (rows.length === 0) return [];
  const names = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...new Set(rows.map((r) => r.requestedBy))]));
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  return rows.map((r) => viewOf(r, nameOf.get(r.requestedBy) ?? 'Former member', now));
}

/**
 * Starts a whole-workspace export (tenant admins). One queued or running
 * export per workspace: when one is already active, it is returned instead
 * (`created: false`), so two admins clicking at once get the same export.
 */
export async function startExport(actor: Actor): Promise<{ created: boolean; export: ExportView }> {
  requireTenantAdmin(actor);
  const now = new Date();
  return withTenantTx(actor.tenantId, async (tx) => {
    let inserted: ExportRow | undefined;
    // Two tries: an active export that finishes between the insert and the read frees the slot.
    for (let attempt = 0; attempt < 2 && !inserted; attempt++) {
      [inserted] = await tx
        .insert(exports)
        .values({ tenantId: actor.tenantId, requestedBy: actor.principalId })
        .onConflictDoNothing({ target: exports.tenantId, where: sql`${exports.status} IN ('queued', 'running')` })
        .returning();
      if (inserted) break;
      const [active] = await tx
        .select()
        .from(exports)
        .where(and(eq(exports.tenantId, actor.tenantId), inArray(exports.status, ['queued', 'running'])));
      if (active) return { created: false, export: (await withRequester(tx, [active], now))[0]! };
    }
    if (!inserted) throw new AppError('internal_error');
    await enqueueJob(tx, {
      tenantId: actor.tenantId,
      queue: 'export.build',
      idempotencyKey: `export:${inserted.id}`,
      payload: { exportId: inserted.id },
    });
    await writeAuditEvent(tx, {
      tenantId: actor.tenantId,
      type: 'export.started',
      actorType: 'user',
      actorId: actor.principalId,
      subjectType: 'export',
      subjectId: inserted.id,
      payload: {},
    });
    return { created: true, export: (await withRequester(tx, [inserted], now))[0]! };
  });
}

/** The workspace's latest exports, newest first (tenant admins). */
export async function listExports(actor: Actor): Promise<ExportView[]> {
  requireTenantAdmin(actor);
  return withTenantTx(actor.tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(exports)
      .where(eq(exports.tenantId, actor.tenantId))
      .orderBy(desc(exports.createdAt), desc(exports.id))
      .limit(LIST_LIMIT);
    return withRequester(tx, rows, new Date());
  });
}

/**
 * A ready export's zip, streamed from storage (tenant admins). Writes
 * `export.downloaded`. 404 for an unknown id (or another workspace's), 410
 * once its link has lapsed, 409 while it is not ready.
 */
export async function downloadExport(
  actor: Actor,
  rawId: string,
  storage: ObjectStorage
): Promise<{ stream: Readable; headers: Record<string, string> }> {
  requireTenantAdmin(actor);
  if (!UUID_REGEX.test(rawId)) throw new AppError('export_not_found');
  const id = rawId.toLowerCase();
  const row = await withTenantTx(actor.tenantId, async (tx) => {
    const [found] = await tx
      .select({ e: exports, slug: tenants.slug })
      .from(exports)
      .innerJoin(tenants, eq(tenants.id, exports.tenantId))
      .where(and(eq(exports.tenantId, actor.tenantId), eq(exports.id, id)));
    if (!found) throw new AppError('export_not_found');
    const { e } = found;
    const lapsed = e.status === 'expired' || (e.status === 'ready' && e.expiresAt !== null && e.expiresAt.getTime() <= Date.now());
    if (lapsed) throw new AppError('export_expired');
    if (e.status !== 'ready' || !e.objectKey) throw new AppError('export_not_ready');
    await writeAuditEvent(tx, {
      tenantId: actor.tenantId,
      type: 'export.downloaded',
      actorType: 'user',
      actorId: actor.principalId,
      subjectType: 'export',
      subjectId: e.id,
      payload: {},
    });
    return found;
  });
  const { stream, sizeBytes } = await storage.getStream(actor.tenantId, row.e.objectKey!);
  const date = (row.e.finishedAt ?? row.e.createdAt).toISOString().slice(0, 10);
  const slug = row.slug.replace(/[^a-z0-9-]/gi, '') || 'workspace';
  return {
    stream,
    headers: {
      ...(sizeBytes > 0 ? { 'content-length': String(sizeBytes) } : {}),
      'content-type': 'application/zip',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${slug}-export-${date}.zip"`,
    },
  };
}
