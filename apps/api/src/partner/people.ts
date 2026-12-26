import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, count, eq, gt, isNull, lte } from 'drizzle-orm';
import {
  getDb,
  memberships,
  partnerAccounts,
  partnerPeople,
  partnerSignInLinks,
  sessions,
  tenants,
  users,
  withTenantTx,
  writeAuditEvent,
  type DbTransaction,
} from '@kinote/db';
import { AppError, SignInLinkRequestSchema, type AuthResponse, type PartnerPeople, type SignInLink } from '@kinote/contracts';
import { sha256Hex } from '@kinote/shared';
import { createSession, forgetSessions } from '../auth/sessions.js';
import { dropMember } from '../routes/admin.js';
import { upsertSpaceGrant } from '../routes/foundations.js';
import { changeAccount, findAccount, ownerOf, type AccountOptions, type AccountRow, type Partner } from './accounts.js';

/** A sign-in link works once and this long: it is made when the person clicks. */
const LINK_SECONDS = 60;
/** How long one sign-in lasts. Not renewed by use: the partner's own sign-in decides who may come back. */
const SESSION_HOURS = 12;
/** People of one account with access at a time, at most. */
const MAX_PEOPLE = 20;
const LINK_PREFIX = 'lwsil_';

const listPeople = async (tx: DbTransaction, accountId: string): Promise<PartnerPeople> => ({
  people: (
    await tx
      .select({ person: partnerPeople, name: users.name })
      .from(partnerPeople)
      .innerJoin(users, eq(users.id, partnerPeople.userId))
      .where(and(eq(partnerPeople.accountId, accountId), isNull(partnerPeople.removedAt)))
      .orderBy(asc(partnerPeople.createdAt), asc(partnerPeople.id))
  ).map(({ person, name }) => ({
    person_ref: person.personRef,
    name,
    created_at: person.createdAt.toISOString(),
    last_sign_in_at: person.lastSignInAt?.toISOString() ?? null,
  })),
});

/** Ends the sessions of these people, inside `tx`. The caller clears the session cache once it has committed. */
async function endSessions(tx: DbTransaction, account: Pick<AccountRow, 'id'>, userId?: string): Promise<void> {
  const people = await tx
    .select({ userId: partnerPeople.userId })
    .from(partnerPeople)
    .where(and(eq(partnerPeople.accountId, account.id), userId ? eq(partnerPeople.userId, userId) : undefined));
  for (const p of people) {
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, p.userId), isNull(sessions.revokedAt)));
  }
}
export const endAccountSessions = (tx: DbTransaction, account: Pick<AccountRow, 'id'>) => endSessions(tx, account);

/**
 * A link that signs one person in to this client's workspace. The person is known by the partner's own reference and
 * never by an email address, so the link can only ever open the login made here, not an account someone already has.
 */
export async function makeSignInLink(p: Partner, externalId: string, input: unknown, o: AccountOptions): Promise<{ workspaceId: string; link: SignInLink }> {
  const body = SignInLinkRequestSchema.parse(input);
  if (!o.publicUrl) throw new AppError('internal_error');
  return changeAccount(p, externalId, async (tx, account) => {
    if (account.closedAt) throw new AppError('account_closed');
    if (account.suspendedAt) throw new AppError('suspended');
    const [known] = await tx
      .select()
      .from(partnerPeople)
      .where(and(eq(partnerPeople.accountId, account.id), eq(partnerPeople.personRef, body.person_ref)));
    let person = known;
    if (!person || person.removedAt) {
      const [active] = await tx
        .select({ n: count() })
        .from(partnerPeople)
        .where(and(eq(partnerPeople.accountId, account.id), isNull(partnerPeople.removedAt)));
      if (active!.n >= MAX_PEOPLE) throw new AppError('limit_reached');
      person = person ? await letBackIn(tx, person.id) : await makePerson(tx, account.id, body);
      await join(tx, p, account, person.userId);
    }
    await tx.update(users).set({ name: body.name }).where(eq(users.id, person.userId));

    const now = new Date();
    await tx.delete(partnerSignInLinks).where(and(eq(partnerSignInLinks.personId, person.id), lte(partnerSignInLinks.expiresAt, now)));
    const secret = LINK_PREFIX + randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + LINK_SECONDS * 1000);
    await tx.insert(partnerSignInLinks).values({ personId: person.id, tokenHash: sha256Hex(secret), expiresAt });
    return {
      workspaceId: account.workspaceId,
      // After the #: a browser never sends that part, so the secret is in no server's or proxy's log.
      link: { url: `${o.publicUrl!.replace(/\/+$/, '')}/partner-sign-in#${secret}`, expires_at: expiresAt.toISOString() },
    };
  });
}

async function makePerson(tx: DbTransaction, accountId: string, body: { person_ref: string; name: string }) {
  const [user] = await tx
    .insert(users)
    .values({ email: `person-${randomUUID()}@partners.invalid`, name: body.name, passwordHash: '!' })
    .returning({ id: users.id });
  const [person] = await tx.insert(partnerPeople).values({ accountId, personRef: body.person_ref, userId: user!.id }).returning();
  return person!;
}

async function letBackIn(tx: DbTransaction, personId: string) {
  const [person] = await tx.update(partnerPeople).set({ removedAt: null }).where(eq(partnerPeople.id, personId)).returning();
  return person!;
}

/** Makes the person a member who edits the client's space and its Internal one, and reads its website's. */
async function join(tx: DbTransaction, p: Partner, account: AccountRow, userId: string): Promise<void> {
  const owner = ownerOf(p, account.workspaceId);
  await withTenantTx(
    account.workspaceId,
    async () => {
      await tx.insert(memberships).values({ tenantId: account.workspaceId, userId, role: 'member' }).onConflictDoNothing();
      await writeAuditEvent(tx, {
        tenantId: account.workspaceId,
        type: 'member.joined',
        actorType: 'user',
        actorId: p.serviceUserId,
        subjectType: 'user',
        subjectId: userId,
        payload: { role: 'member' },
      });
    },
    tx
  );
  for (const [spaceId, role] of [[account.spaceId, 'editor'], [account.internalSpaceId, 'editor'], [account.websiteSpaceId, 'viewer']] as const) {
    await upsertSpaceGrant(owner, spaceId, { principal_type: 'user', principal_id: userId, role }, tx);
  }
}

/** The people who have access now. */
export async function readPeople(p: Partner, externalId: string): Promise<{ workspaceId: string; people: PartnerPeople }> {
  return getDb().transaction(async (tx) => {
    const account = await findAccount(tx, p, externalId);
    return { workspaceId: account.workspaceId, people: await listPeople(tx, account.id) };
  });
}

/** Takes one person's access away: sessions, unused links and membership. Doing it again changes nothing. */
export async function removePerson(
  p: Partner,
  externalId: string,
  personRef: string
): Promise<{ workspaceId: string; userId: string; people: PartnerPeople }> {
  const done = await changeAccount(p, externalId, async (tx, account) => {
    const [person] = await tx
      .select()
      .from(partnerPeople)
      .where(and(eq(partnerPeople.accountId, account.id), eq(partnerPeople.personRef, personRef)));
    if (!person) throw new AppError('not_found');
    if (!person.removedAt) {
      await tx.update(partnerPeople).set({ removedAt: new Date() }).where(eq(partnerPeople.id, person.id));
      await tx.delete(partnerSignInLinks).where(eq(partnerSignInLinks.personId, person.id));
      await endSessions(tx, account, person.userId);
      try {
        await dropMember(ownerOf(p, account.workspaceId), person.userId, 'member.removed', tx);
      } catch (err) {
        // Someone in the workspace had already taken them out.
        if (!(err instanceof AppError && err.code === 'principal_not_found')) throw err;
      }
    }
    return { workspaceId: account.workspaceId, userId: person.userId, people: await listPeople(tx, account.id) };
  });
  forgetSessions();
  return done;
}

/** Exchanges a link's secret for a session. Every failure is the same `link_invalid`. */
export async function useSignInLink(secret: string): Promise<AuthResponse> {
  const invalid = () => new AppError('link_invalid');
  if (!secret.startsWith(LINK_PREFIX)) throw invalid();
  return getDb().transaction(async (tx) => {
    const now = new Date();
    const usable = and(eq(partnerSignInLinks.tokenHash, sha256Hex(secret)), isNull(partnerSignInLinks.usedAt), gt(partnerSignInLinks.expiresAt, now));
    const [named] = await tx
      .select({ accountId: partnerPeople.accountId })
      .from(partnerSignInLinks)
      .innerJoin(partnerPeople, eq(partnerPeople.id, partnerSignInLinks.personId))
      .where(usable);
    if (!named) throw invalid();
    // The account first, as every partner call does, and held until the session is in: a suspend or a removal at this
    // moment waits, then ends it.
    const [account] = await tx.select().from(partnerAccounts).where(eq(partnerAccounts.id, named.accountId)).for('share');
    if (!account || account.suspendedAt || account.closedAt) throw invalid();
    const [link] = await tx.update(partnerSignInLinks).set({ usedAt: now }).where(usable).returning({ personId: partnerSignInLinks.personId });
    if (!link) throw invalid();
    const [found] = await tx
      .select({ user: { id: users.id, email: users.email, name: users.name } })
      .from(partnerPeople)
      .innerJoin(users, eq(users.id, partnerPeople.userId))
      .where(eq(partnerPeople.id, link.personId));
    const [member] = await withTenantTx(
      account.workspaceId,
      () =>
        tx
          .select({ role: memberships.role, id: tenants.id, name: tenants.name, slug: tenants.slug })
          .from(memberships)
          .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
          .where(and(eq(memberships.tenantId, account.workspaceId), eq(memberships.userId, found!.user.id), isNull(tenants.deletedAt))),
      tx
    );
    if (!member) throw invalid();
    await tx.update(partnerPeople).set({ lastSignInAt: now }).where(eq(partnerPeople.id, link.personId));
    const session = await createSession(found!.user.id, { tx, hours: SESSION_HOURS });
    return {
      user: found!.user,
      session: { token: session.token, expiresAt: session.expiresAt.toISOString() },
      joined: { tenant: { id: member.id, name: member.name, slug: member.slug }, role: member.role },
    };
  });
}
