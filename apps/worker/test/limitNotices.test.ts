import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { getDb, memberships, periodOf, tenantBilling, tenantLimits, tenantStorage, tenantUsage, tenants, users, withTenantTx } from '@kinote/db';
import { MemoryMailer } from '@kinote/shared';
import { runLimitNotices } from '../src/limitNotices.js';
import { scheduleSweep } from '../src/schedule.js';
import { useTestDb } from '../../api/test/support/testkit.js';

const now = new Date('2026-11-10T12:00:00Z');
const log = { error: () => {}, info: () => {} };

type Role = 'owner' | 'admin' | 'member' | 'viewer';

async function person(email: string): Promise<string> {
  const [u] = await getDb().insert(users).values({ email, name: email.split('@')[0]!, passwordHash: '!' }).returning();
  return u!.id;
}

/** A workspace with members and limits: 100 credits a month (10% grace), 10 index credits, 1000 bytes, 10 seats. */
async function workspace(
  name: string,
  members: { email: string; role: Role }[],
  limits: Partial<typeof tenantLimits.$inferInsert> = {}
): Promise<string> {
  const id = randomUUID();
  const slug = `w-${id.slice(0, 8)}`;
  const people = await Promise.all(members.map(async (m) => ({ ...m, userId: await person(m.email) })));
  await withTenantTx(id, async (tx) => {
    await tx.insert(tenants).values({ id, name, slug });
    for (const p of people) await tx.insert(memberships).values({ tenantId: id, userId: p.userId, role: p.role });
    await tx.insert(tenantLimits).values({
      tenantId: id,
      creditsPerMonth: 100,
      indexCreditsPerMonth: 10,
      storageBytes: 1000,
      seats: 10,
      gracePercent: 10,
      ...limits,
    });
  });
  return id;
}

async function usage(tenantId: string, u: { credits?: number; index?: number }, at = now) {
  await withTenantTx(tenantId, (tx) =>
    tx
      .insert(tenantUsage)
      .values({
        tenantId,
        period: periodOf(1, at).key,
        creditsUsedMilli: (u.credits ?? 0) * 1000,
        indexCreditsUsedMilli: (u.index ?? 0) * 1000,
      })
      .onConflictDoUpdate({
        target: [tenantUsage.tenantId, tenantUsage.period],
        set: { creditsUsedMilli: (u.credits ?? 0) * 1000, indexCreditsUsedMilli: (u.index ?? 0) * 1000 },
      })
  );
}

async function storage(tenantId: string, bytes: number) {
  await withTenantTx(tenantId, (tx) => tx.insert(tenantStorage).values({ tenantId, bytes }));
}

const team = (tag: string) => [
  { email: `owner-${tag}@example.test`, role: 'owner' as const },
  { email: `admin-${tag}@example.test`, role: 'admin' as const },
  { email: `member-${tag}@example.test`, role: 'member' as const },
];

const subjects = (mailer: MemoryMailer) => mailer.sent.map((m) => m.subject);

describe('limit emails', () => {
  useTestDb();

  it('crossing the credit limit sends one "close to" email to the owner and admins, and a second sweep sends nothing', async () => {
    const id = await workspace('Surf studio', team('near'));
    await usage(id, { credits: 100 }); // at L: over, still inside the grace
    const mailer = new MemoryMailer();
    expect((await runLimitNotices({ mailer, now, log })).sent).toBe(2);
    expect(mailer.sent.map((m) => m.to).sort()).toEqual(['admin-near@example.test', 'owner-near@example.test']);
    expect(new Set(subjects(mailer))).toEqual(new Set(['Surf studio is close to its AI credit limit']));
    const mail = mailer.sent[0]!;
    expect(mail.text).toContain('Used: 100 AI credits');
    expect(mail.text).toContain('Limit: 100 AI credits');
    expect(mail.text).toContain('Resets on: 1 Dec 2026');

    expect((await runLimitNotices({ mailer, now, log })).sent).toBe(0);
    expect(mailer.sent).toHaveLength(2);
  });

  it('exhausted credits send "used its AI credits" once, without the "close to" email', async () => {
    const id = await workspace('Surf studio', team('done'));
    await usage(id, { credits: 110 });
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    expect(new Set(subjects(mailer))).toEqual(new Set(['Surf studio has used its AI credits for this month']));
    await runLimitNotices({ mailer, now, log });
    expect(mailer.sent).toHaveLength(2);
  });

  it('the next period can send again', async () => {
    const id = await workspace('Surf studio', [{ email: 'owner-next@example.test', role: 'owner' }]);
    await usage(id, { credits: 110 });
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    const later = new Date(periodOf(1, now).end.getTime() + 60_000);
    await usage(id, { credits: 110 }, later);
    await runLimitNotices({ mailer, now: later, log });
    expect(subjects(mailer)).toEqual([
      'Surf studio has used its AI credits for this month',
      'Surf studio has used its AI credits for this month',
    ]);
  });

  it('indexing, storage and seats each have their email', async () => {
    const id = await workspace('Surf studio', [
      { email: 'owner-all@example.test', role: 'owner' },
      { email: 'a@example.test', role: 'member' },
      { email: 'b@example.test', role: 'member' },
    ], { seats: 3 });
    await usage(id, { index: 11 });
    await storage(id, 1000);
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    expect(new Set(subjects(mailer))).toEqual(
      new Set([
        'Surf studio has paused indexing for this month',
        'Surf studio is out of storage',
        'Surf studio is using all its seats',
      ])
    );
  });

  it('storage at 80% sends the "close to" email', async () => {
    const id = await workspace('Surf studio', [{ email: 'owner-st@example.test', role: 'owner' }]);
    await storage(id, 850);
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    expect(subjects(mailer)).toEqual(['Surf studio is close to its storage limit']);
  });

  it('a suspended workspace gets no indexing email: that hold is billing, not a limit', async () => {
    const id = await workspace('Surf studio', [{ email: 'owner-sus@example.test', role: 'owner' }]);
    await withTenantTx(id, (tx) => tx.insert(tenantBilling).values({ tenantId: id, state: 'suspended' }));
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    expect(subjects(mailer)).not.toContain('Surf studio has paused indexing for this month');
  });

  it('the Upgrade button goes to the billing page when there is one', async () => {
    const id = await workspace('Surf studio', [{ email: 'owner-up@example.test', role: 'owner' }]);
    await withTenantTx(id, (tx) => tx.insert(tenantBilling).values({ tenantId: id, manageUrl: 'https://console.example/portal' }));
    await usage(id, { credits: 110 });
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    expect(mailer.sent[0]!.text).toContain('Upgrade: https://console.example/portal');
  });

  it('an unlimited workspace, or one with nobody to tell, sends nothing and fails nothing', async () => {
    const unlimited = await workspace('Free for all', [{ email: 'owner-free@example.test', role: 'owner' }], {
      creditsPerMonth: null,
      indexCreditsPerMonth: null,
      storageBytes: null,
      seats: null,
    });
    await usage(unlimited, { credits: 5000, index: 5000 });
    const nobody = await workspace('Nobody', [{ email: 'm@example.test', role: 'member' }]);
    await usage(nobody, { credits: 110 });
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    expect(mailer.sent).toHaveLength(0);
  });

  it('without a mailer nothing is recorded, so emails go out once mail is set up', async () => {
    const id = await workspace('Surf studio', [{ email: 'owner-later@example.test', role: 'owner' }]);
    await usage(id, { credits: 110 });
    expect((await runLimitNotices({ mailer: null, now, log })).sent).toBe(0);
    const mailer = new MemoryMailer();
    await runLimitNotices({ mailer, now, log });
    expect(mailer.sent).toHaveLength(1);
  });
});

describe('the sweep schedule', () => {
  it('runs at once, then every interval, never two at a time, and stops on abort', async () => {
    let running = 0;
    let maxRunning = 0;
    let runs = 0;
    const release: (() => void)[] = [];
    const controller = new AbortController();
    const done = scheduleSweep({
      intervalMs: 5,
      signal: controller.signal,
      run: async () => {
        runs++;
        running++;
        maxRunning = Math.max(maxRunning, running);
        await new Promise<void>((r) => release.push(r));
        running--;
      },
      log,
      failed: 'sweep failed',
    });
    await new Promise((r) => setTimeout(r, 30)); // several intervals pass while the first run is still going
    expect(runs).toBe(1);
    release.shift()!();
    await new Promise((r) => setTimeout(r, 20));
    expect(runs).toBe(2);
    controller.abort();
    release.shift()!();
    await done;
    expect(maxRunning).toBe(1);
  });
});
