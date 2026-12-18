import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb, limitNotices, memberships, readStanding, rowsOf, tenantBilling, tenants, users, withTenantTx, type LimitNoticeKind } from '@kinote/db';
import { countSeats, creditVerdict, indexHeld } from '@kinote/core';
import { composeMail, emails, trySend, type Mailer } from '@kinote/shared';

type Log = { error: (obj: object, msg: string) => void };

interface Due {
  kind: LimitNoticeKind;
  used: number;
  limit: number;
}

/**
 * Sends the nearing-a-limit and limit-reached emails to each workspace's owners and admins, once per workspace,
 * billing period and kind: the limit_notices row is inserted first and the email goes only when the row is new.
 * The thresholds are the ones the app enforces (packages/core/src/usage). Without a mailer nothing is recorded.
 */
export async function runLimitNotices(deps: { mailer: Mailer | null; now: Date; log: Log }): Promise<{ sent: number }> {
  const { mailer, now, log } = deps;
  if (!mailer) return { sent: 0 };
  const ids = rowsOf<{ id: string }>(await getDb().execute(sql`SELECT public.tenants_with_limits() AS id`)).map((r) => r.id);
  let sent = 0;
  for (const tenantId of ids) {
    try {
      const outgoing = await withTenantTx(tenantId, async (tx) => {
        const standing = await readStanding(tx, tenantId, now);
        const limits = standing.limits;
        if (!limits) return [];
        const due: Due[] = [];
        const credits = creditVerdict(standing);
        if (credits.limitCredits !== null && (credits.state === 'over' || credits.state === 'exhausted')) {
          due.push({ kind: credits.state === 'exhausted' ? 'credits_reached' : 'credits_nearing', used: credits.usedCredits, limit: credits.limitCredits });
        }
        if (!standing.suspended && limits.indexCreditsPerMonth !== null && indexHeld(standing)) {
          due.push({ kind: 'indexing_reached', used: standing.indexCreditsUsedMilli / 1000, limit: limits.indexCreditsPerMonth });
        }
        if (limits.storageBytes !== null) {
          const used = standing.storageBytes;
          if (used >= limits.storageBytes) due.push({ kind: 'storage_reached', used, limit: limits.storageBytes });
          else if (used * 100 >= limits.storageBytes * 80) due.push({ kind: 'storage_nearing', used, limit: limits.storageBytes });
        }
        if (limits.seats !== null) {
          const used = await countSeats(tx, tenantId, now);
          if (used >= limits.seats) due.push({ kind: 'seats_reached', used, limit: limits.seats });
        }
        if (due.length === 0) return [];

        const people = await tx
          .select({ email: users.email })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(and(eq(memberships.tenantId, tenantId), inArray(memberships.role, ['owner', 'admin'])));
        const to = [...new Set(people.map((p) => p.email))];
        if (to.length === 0) return [];

        const [tenant] = await tx.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
        const [billing] = await tx.select({ manageUrl: tenantBilling.manageUrl }).from(tenantBilling).where(eq(tenantBilling.tenantId, tenantId));
        if (!tenant) return [];
        const upgradeUrl = billing?.manageUrl ?? `${mailer.publicUrl}/w/${tenant.slug}/admin/workspace`;

        const out: { to: string[]; content: ReturnType<typeof emails.limitNotice> }[] = [];
        for (const d of due) {
          const added = await tx
            .insert(limitNotices)
            .values({ tenantId, periodKey: standing.period.key, kind: d.kind, sentAt: now })
            .onConflictDoNothing()
            .returning({ kind: limitNotices.kind });
          if (added.length === 0) continue;
          out.push({ to, content: emails.limitNotice({ kind: d.kind, workspaceName: tenant.name, used: d.used, limit: d.limit, resetsOn: standing.period.end, upgradeUrl }) });
        }
        return out;
      });
      // Sent after the rows are committed: a failed send is logged, never retried into a duplicate.
      for (const o of outgoing) {
        for (const address of o.to) if (await trySend(mailer, composeMail(mailer, address, o.content), log)) sent++;
      }
    } catch (err) {
      log.error({ err, tenantId }, 'limit emails failed for a workspace');
    }
  }
  return { sent };
}

/** How often the worker sweeps for limit emails. */
export const LIMIT_SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Runs `run` at once and then `intervalMs` after each run ends, so two sweeps never overlap (several worker
 * processes may each sweep: the limit_notices row keeps the emails to one each). Resolves when `signal` aborts
 * and the run in progress, if any, has finished. A failing run is logged and the schedule carries on.
 */
export async function scheduleLimitNotices(o: {
  intervalMs: number;
  signal: AbortSignal;
  run: () => Promise<unknown>;
  log: Log;
}): Promise<void> {
  while (!o.signal.aborted) {
    try {
      await o.run();
    } catch (err) {
      o.log.error({ err }, 'limit email sweep failed');
    }
    if (o.signal.aborted) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, o.intervalMs);
      o.signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
    });
  }
}
