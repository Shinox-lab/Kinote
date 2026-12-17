import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { documents, getDb, memberships, rowsOf, spaceGrants, spaces, tenants, users, withTenantTx } from '@kinote/db';
import { AppError, type DemoSeedStatus } from '@kinote/contracts';
import {
  demoPeople,
  readDemoFiles,
  seedDemo,
  uniqueSuffix,
  uploadDemoFiles,
  type Actor,
  type DemoAccount,
  type DemoHttp,
} from '@kinote/core';
import { createSession } from '../auth/sessions.js';
import { requireTenantAdmin } from './admin.js';

const runs = new Map<string, { state: 'running' | 'done' | 'failed'; error?: string }>();

/** Whether demo content is being added to (or reset in) the workspace right now. */
export function demoSeedRunning(tenantId: string): boolean {
  return runs.get(tenantId)?.state === 'running';
}

async function isEmpty(actor: Actor): Promise<boolean> {
  return withTenantTx(actor.tenantId, async (tx) => {
    const [own] = await tx.select({ n: sql<number>`count(*)::int` }).from(spaces).where(eq(spaces.kind, 'normal'));
    const [docs] = await tx.select({ n: sql<number>`count(*)::int` }).from(documents);
    return own.n === 0 && docs.n === 0;
  });
}

/**
 * What the demo marker allows (migration 0054): `demo`, the demo content went in (only such a workspace can be reset);
 * `paid`, it is on a plan other than the default (Free) one, so it is never wiped; `own`, something was made in it
 * since the demo went in, so deleting it keeps it; `ownDocs`, a live page or file was added since, so it is not reset
 * (migration 0055).
 */
export async function demoGuard(tenantId: string): Promise<{ demo: boolean; paid: boolean; own: boolean; ownDocs: boolean }> {
  return withTenantTx(tenantId, async (tx) => {
    const [row] = rowsOf<{ demo: boolean; paid: boolean; own: boolean; own_docs: boolean }>(
      await tx.execute(sql`
        SELECT demo_seeded_at IS NOT NULL AS demo, public.demo_on_paid_plan(id) AS paid, public.demo_own_content(id) AS own,
          public.demo_own_documents(id) AS own_docs
        FROM tenants WHERE id = ${tenantId}::uuid`)
    );
    return { demo: row?.demo === true, paid: row?.paid === true, own: row?.own === true, ownDocs: row?.own_docs === true };
  });
}

/** Why a demo workspace cannot be reset now, if it cannot. */
function resetRefusal(g: { demo: boolean; paid: boolean; ownDocs: boolean }) {
  if (!g.demo) return undefined;
  if (g.paid) return 'demo_reset_paid_plan' as const;
  if (g.ownDocs) return 'demo_reset_own_pages' as const;
  return undefined;
}

/** Marks the workspace as holding the demo content as of now (the database's clock, which dates its rows). */
async function markDemo(tenantId: string): Promise<void> {
  await withTenantTx(tenantId, (tx) => tx.update(tenants).set({ demoSeededAt: sql`now()` }).where(eq(tenants.id, tenantId)));
}

/** Flags a page or file the seed just made as the demo's, not someone's own (documents.demo, migration 0055). */
async function flagDemoDocument(tenantId: string, documentId: unknown): Promise<void> {
  if (typeof documentId !== 'string') return;
  await withTenantTx(tenantId, (tx) =>
    tx.update(documents).set({ demo: true }).where(and(eq(documents.tenantId, tenantId), eq(documents.id, documentId)))
  );
}

export async function demoSeedStatus(actor: Actor): Promise<DemoSeedStatus> {
  requireTenantAdmin(actor);
  const run = runs.get(actor.tenantId);
  const idle = run?.state !== 'running';
  const g = await demoGuard(actor.tenantId);
  const refusal = resetRefusal(g);
  return {
    state: run?.state ?? 'idle',
    canSeed: idle && (await isEmpty(actor)),
    canReset: idle && g.demo && !refusal,
    purgeOnDelete: g.demo && !g.paid && !g.own,
    ...(refusal ? { resetRefusal: refusal } : {}),
    ...(run?.error ? { error: run.error } : {}),
  };
}

function multipart(fields: Record<string, string>, file: { name: string; mimeType: string; buffer: Buffer }) {
  const boundary = `----kinote${uniqueSuffix()}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  const fileName = file.name.replace(/["\r\n]/g, '_');
  parts.push(
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${file.mimeType}\r\n\r\n`),
    file.buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  );
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** The demo's api access in-process: every call goes through the real routes, as that person. */
function injectHttp(app: FastifyInstance): DemoHttp {
  const headers = (account?: DemoAccount, tenantId?: string) => ({
    ...(account ? { authorization: `Bearer ${account.token}` } : {}),
    ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
  });
  return {
    async json(path, o = {}) {
      const method = o.method ?? 'GET';
      const res = await app.inject({
        method,
        url: `/api/v1${path}`,
        headers: headers(o.account, o.tenantId),
        payload: o.data as object | undefined,
      });
      if (res.statusCode >= 400) throw new Error(`${method} ${path} -> ${res.statusCode} ${res.body}`);
      const out = res.body ? res.json() : null;
      if (method === 'POST' && path === '/pages' && o.tenantId) await flagDemoDocument(o.tenantId, out?.id);
      return out as never;
    },
    async upload({ account, tenantId, spaceId, file }) {
      const body = multipart({ space_id: spaceId }, file);
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/files',
        headers: { ...headers(account, tenantId), 'content-type': body.contentType },
        payload: body.payload,
      });
      if (res.statusCode >= 400) throw new Error(`upload ${file.name} -> ${res.statusCode} ${res.body}`);
      const id = res.json().document.id as string;
      await flagDemoDocument(tenantId, id);
      return id;
    },
  };
}

/** The three colleagues of the demo: real rows with no usable password (nobody can sign in as them). */
async function colleagues(suffix: string): Promise<Record<'tomas' | 'mei' | 'jonah', DemoAccount>> {
  const out = {} as Record<'tomas' | 'mei' | 'jonah', DemoAccount>;
  for (const key of ['tomas', 'mei', 'jonah'] as const) {
    const email = `${key}-${suffix}@demo.example`;
    // Confirmed: with mail on, only a confirmed account may accept an invitation. Made-up @demo.example addresses with
    // no password, so nobody can sign in as them.
    const [user] = await getDb()
      .insert(users)
      .values({ email, name: demoPeople[key].name, passwordHash: '!', emailVerifiedAt: new Date() })
      .returning();
    out[key] = { token: (await createSession(user.id)).token, user: { id: user.id, name: user.name, email } };
  }
  return out;
}

/**
 * After a reset the spaces are new: the workspace's other members (not its admins, who see every space) get a grant
 * on each, as they would on joining the demo: viewers as viewer, members as reviewer where review is on, else editor.
 */
async function grantMembers(tenantId: string, skip: string[]): Promise<void> {
  await withTenantTx(tenantId, async (tx) => {
    const people = await tx
      .select({ userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(and(inArray(memberships.role, ['member', 'viewer']), notInArray(memberships.userId, skip)));
    const live = await tx.select().from(spaces).where(and(eq(spaces.kind, 'normal'), isNull(spaces.archivedAt)));
    const rows = people.flatMap((p) =>
      live.map((s) => ({
        tenantId,
        spaceId: s.id,
        principalType: 'user' as const,
        principalId: p.userId,
        role: p.role === 'viewer' ? ('viewer' as const) : s.reviewRequired ? ('reviewer' as const) : ('editor' as const),
      }))
    );
    if (rows.length) await tx.insert(spaceGrants).values(rows).onConflictDoNothing();
  });
}

/**
 * Starts adding the Northwind Studio demo content to the actor's workspace, which must be empty; with `reset`, first
 * empties a workspace it was added to before (everything but its members and Inbox goes) and then adds it again. The
 * actor stands in for Priya (the owner); Tomás, Mei and Jonah are added as members. Runs in the background (a minute
 * or two, while the worker indexes the pages): poll `demoSeedStatus`. `afterWipe` runs once the old content is gone
 * (the api closes the workspace's live editing sessions there).
 */
export async function startDemoSeed(
  app: FastifyInstance,
  req: FastifyRequest,
  actor: Actor,
  o: { reset?: boolean; afterWipe?: () => Promise<void> } = {}
): Promise<void> {
  requireTenantAdmin(actor);
  if (runs.get(actor.tenantId)?.state === 'running') throw new AppError('demo_seed_running');
  if (o.reset) {
    const g = await demoGuard(actor.tenantId);
    if (!g.demo) throw new AppError('not_demo_workspace');
    const refusal = resetRefusal(g);
    if (refusal) throw new AppError(refusal);
  } else if (!(await isEmpty(actor))) {
    throw new AppError('workspace_not_empty');
  }
  const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (!token) throw new AppError('unauthenticated');

  const tenantId = actor.tenantId;
  runs.set(tenantId, { state: 'running' });
  const log = req.log;
  void (async () => {
    // Whether this run has marked the workspace. A reset whose wipe failed must not mark it: the marker would move past
    // the work made since the demo went in, and deleting the workspace would then purge that work.
    let marked = false;
    try {
      if (o.reset) {
        await withTenantTx(tenantId, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${tenantId}::uuid)`));
        await o.afterWipe?.();
      }
      // Marked first, so a run that stops half way can still be reset; marked again when it ends (below), so what the
      // run made does not count as the workspace's own content.
      await markDemo(tenantId);
      marked = true;
      const [me] = await getDb().select().from(users).where(eq(users.id, actor.principalId));
      const owner: DemoAccount = { token, user: { id: me.id, name: me.name, email: me.email } };
      const others = await colleagues(uniqueSuffix());
      const http = injectHttp(app);
      const demo = await seedDemo(http, {
        into: { owner, tenantId, slug: '' },
        accounts: { priya: owner, ...others },
      });
      await uploadDemoFiles(http, demo, readDemoFiles());
      if (o.reset) await grantMembers(tenantId, [me.id, ...Object.values(others).map((a) => a.user.id)]);
      await markDemo(tenantId);
      runs.set(tenantId, { state: 'done' });
    } catch (err) {
      log.error({ err }, 'demo seed failed');
      if (marked) await markDemo(tenantId).catch((e: unknown) => log.error({ err: e }, 'demo seed: marking failed'));
      runs.set(tenantId, { state: 'failed', error: err instanceof Error ? err.message.slice(0, 300) : 'failed' });
    }
  })();
}
