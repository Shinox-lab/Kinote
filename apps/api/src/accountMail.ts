import { eq, sql } from 'drizzle-orm';
import { agents, getDb, memberships, rowsOf, tenants, users, withTenantTx } from '@kinote/db';
import type { Actor } from '@kinote/core';
import { emails, type Connection } from '@kinote/shared';
import { composeMail, trySend, type Mailer } from './mail.js';

type Log = { error: (obj: object, msg: string) => void };

/**
 * Runs an email's lookups and send. Anything that goes wrong is logged and swallowed: an answer never depends on
 * an email (Global Constraints, "Sending never decides an answer").
 */
async function quietly(log: Log, what: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (err) {
    log.error({ err }, `${what} email failed`);
  }
}

/** After someone confirms their address: three first steps and a button to their workspace, or to create one. */
export function mailWelcome(mailer: Mailer, user: { id: string; email: string; name: string }, log: Log): Promise<void> {
  return quietly(log, 'welcome', async () => {
    const [first] = rowsOf<{ slug: string }>(
      await getDb().execute(sql`SELECT slug FROM my_tenants(${user.id}::uuid) ORDER BY name LIMIT 1`)
    );
    const startUrl = first ? `${mailer.publicUrl}/w/${first.slug}` : `${mailer.publicUrl}/new-workspace`;
    const content = emails.welcome({ name: user.name, email: user.email, startUrl, hasWorkspace: !!first });
    await trySend(mailer, composeMail(mailer, user.email, content), log);
  });
}

/** After a password change or a reset: what to do if it wasn't them. */
export function mailPasswordChanged(mailer: Mailer, email: string, log: Log): Promise<void> {
  return quietly(log, 'password changed', () =>
    trySend(
      mailer,
      composeMail(mailer, email, emails.passwordChanged({ email, when: new Date(), resetUrl: `${mailer.publicUrl}/forgot-password` })),
      log
    )
  );
}

/**
 * After a person adds something that can act on a workspace with their account (an agent token, a source, an app
 * signed in with OAuth): tells that person, with the admin page where it can be revoked.
 */
export function mailNewConnection(
  mailer: Mailer,
  actor: Actor,
  connection: Connection,
  log: Log
): Promise<void> {
  return quietly(log, 'new connection', async () => {
    if (actor.principalType !== 'user') return;
    const [user] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, actor.principalId));
    const [tenant] = await withTenantTx(actor.tenantId, (tx) =>
      tx.select({ name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, actor.tenantId))
    );
    if (!user || !tenant) return;
    const content = emails.newConnection({
      email: user.email,
      connection,
      workspaceName: tenant.name,
      when: new Date(),
      manageUrl: `${mailer.publicUrl}/w/${tenant.slug}/admin/${connection.kind === 'source' ? 'sources' : 'agents'}`,
      resetUrl: `${mailer.publicUrl}/forgot-password`,
    });
    await trySend(mailer, composeMail(mailer, user.email, content), log);
  });
}

/** After an admin issues an agent token: names the agent. */
export function mailNewAgentToken(mailer: Mailer, actor: Actor, agentId: string, log: Log): Promise<void> {
  return quietly(log, 'new agent token', async () => {
    const [agent] = await withTenantTx(actor.tenantId, (tx) =>
      tx.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId))
    );
    if (agent) await mailNewConnection(mailer, actor, { kind: 'agent-token', agentName: agent.name }, log);
  });
}

/** Who to tell when a workspace is deleted: read before it goes. Null when it can't be read. */
export async function workspaceAudience(
  actor: Actor,
  log: Log
): Promise<{ workspaceName: string; byName: string; emails: string[] } | null> {
  try {
    return await withTenantTx(actor.tenantId, async (tx) => {
      const [tenant] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, actor.tenantId));
      if (!tenant) return null;
      const members = await tx
        .select({ id: users.id, email: users.email, name: users.name })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.tenantId, actor.tenantId));
      const by = members.find((m) => m.id === actor.principalId);
      return { workspaceName: tenant.name, byName: by?.name ?? 'An owner', emails: [...new Set(members.map((m) => m.email))] };
    });
  } catch (err) {
    log.error({ err }, 'reading who to tell about a deleted workspace failed');
    return null;
  }
}

/** After a workspace is deleted: every member, the owner who deleted it included. */
export function mailWorkspaceDeleted(
  mailer: Mailer,
  audience: { workspaceName: string; byName: string; emails: string[] },
  log: Log
): Promise<void> {
  return quietly(log, 'workspace deleted', async () => {
    const when = new Date();
    // In parallel: the delete request waits for these, and a slow mail server shouldn't cost it once per member.
    await Promise.all(
      audience.emails.map((email) =>
        trySend(mailer, composeMail(mailer, email, emails.workspaceDeleted({ workspaceName: audience.workspaceName, byName: audience.byName, when, email })), log)
      )
    );
  });
}
