import { randomBytes, randomUUID } from 'node:crypto';
import { and, asc, count, eq, gt, isNull, lte, ne } from 'drizzle-orm';
import {
  emailTokens,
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
import { isUsableHash } from '../auth/password.js';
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
      .select({ person: partnerPeople, name: users.name, passwordHash: users.passwordHash })
      .from(partnerPeople)
      .innerJoin(users, eq(users.id, partnerPeople.userId))
      .where(and(eq(partnerPeople.accountId, accountId), isNull(partnerPeople.removedAt)))
      .orderBy(asc(partnerPeople.createdAt), asc(partnerPeople.id))
  ).map(({ person, name, passwordHash }) => ({
    person_ref: person.personRef,
    name,
    created_at: person.createdAt.toISOString(),
    last_sign_in_at: person.lastSignInAt?.toISOString() ?? null,
    own_login: isUsableHash(passwordHash) ? ('set' as const) : person.ownLoginAllowed ? ('allowed' as const) : ('no' as const),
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
  const made = await changeAccount(p, externalId, async (tx, account) => {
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
    if (body.own_login) await tx.update(partnerPeople).set({ ownLoginAllowed: true }).where(eq(partnerPeople.id, person.id));
    if (body.own_login === false) await endOwnLogin(tx, person);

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
  if (body.own_login === false) forgetSessions();
  return made;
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
      await endOwnLogin(tx, person);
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

const NOTHING_PENDING = { pendingEmail: null, pendingPasswordHash: null, pendingTokenHash: null, pendingExpiresAt: null };

/**
 * Takes away a person's own login, set up or only asked for, with the sessions and password links it gave. Their
 * address is free again. The caller holds the account's row, and clears the session cache once it has committed.
 */
async function endOwnLogin(tx: DbTransaction, person: { id: string; userId: string }): Promise<void> {
  await tx.update(partnerPeople).set({ ownLoginAllowed: false, ...NOTHING_PENDING }).where(eq(partnerPeople.id, person.id));
  await tx
    .update(users)
    .set({ email: `person-${randomUUID()}@partners.invalid`, passwordHash: '!', emailVerifiedAt: null })
    .where(and(eq(users.id, person.userId), ne(users.passwordHash, '!')));
  await tx.delete(emailTokens).where(eq(emailTokens.userId, person.userId));
  // A session from a partner's link is never renewed; one from a password is.
  await tx
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, person.userId), eq(sessions.renews, true), isNull(sessions.revokedAt)));
}

/**
 * The person behind a user, with their account's row held: a suspend, a removal or taking the login away at this
 * moment waits, then sees what was done here. Null for anyone no partner let in.
 */
async function holdPerson(tx: DbTransaction, userId: string) {
  const [named] = await tx.select({ accountId: partnerPeople.accountId }).from(partnerPeople).where(eq(partnerPeople.userId, userId));
  if (!named) return null;
  const [account] = await tx.select().from(partnerAccounts).where(eq(partnerAccounts.id, named.accountId)).for('share');
  const [found] = await tx
    .select({ person: partnerPeople, user: users })
    .from(partnerPeople)
    .innerJoin(users, eq(users.id, partnerPeople.userId))
    .where(eq(partnerPeople.userId, userId));
  return { account: account!, person: found!.person, user: found!.user };
}
type Held = NonNullable<Awaited<ReturnType<typeof holdPerson>>>;

/** Refuses someone whose account is not open, or who may not have a login of their own. */
function assertOwnLogin({ account, person }: Held): void {
  if (account.closedAt) throw new AppError('account_closed');
  if (account.suspendedAt) throw new AppError('suspended');
  if (person.removedAt || !person.ownLoginAllowed) throw new AppError('invalid_credentials');
}

/** Refuses, before a password link is used up, someone a partner let in who could not sign in with the result. */
export async function assertMaySignIn(userId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    const held = await holdPerson(tx, userId);
    if (held) assertOwnLogin(held);
  });
}

/** A session for someone who gave their password. Someone a partner let in gets one only while they may have a login. */
export async function openPasswordSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  return getDb().transaction(async (tx) => {
    const held = await holdPerson(tx, userId);
    if (held) {
      assertOwnLogin(held);
      if (!isUsableHash(held.user.passwordHash)) throw new AppError('invalid_credentials');
      await tx.update(partnerPeople).set({ lastSignInAt: new Date() }).where(eq(partnerPeople.id, held.person.id));
    }
    return createSession(userId, { tx });
  });
}

/** How long the emailed link to confirm a login works, as for a new account. */
const CONFIRM_MS = 24 * 60 * 60 * 1000;
const CONFIRM_PREFIX = 'lwpl_';

/**
 * Keeps the login a signed-in person asked for until they confirm it, and answers the secret to mail them. An earlier
 * link stops working. `taken`: the address has an account, so nothing is kept.
 */
export async function askOwnLogin(
  userId: string,
  login: { email: string; passwordHash: string }
): Promise<{ taken: true } | { taken: false; secret: string; workspaceName: string }> {
  return getDb().transaction(async (tx) => {
    const held = await holdPerson(tx, userId);
    if (!held || isUsableHash(held.user.passwordHash) || held.person.removedAt || !held.person.ownLoginAllowed) throw new AppError('forbidden');
    assertOwnLogin(held);
    const [other] = await tx.select({ id: users.id }).from(users).where(eq(users.email, login.email));
    if (other) return { taken: true as const };
    const secret = CONFIRM_PREFIX + randomBytes(32).toString('base64url');
    await tx
      .update(partnerPeople)
      .set({
        pendingEmail: login.email,
        pendingPasswordHash: login.passwordHash,
        pendingTokenHash: sha256Hex(secret),
        pendingExpiresAt: new Date(Date.now() + CONFIRM_MS),
      })
      .where(eq(partnerPeople.id, held.person.id));
    const { workspaceId } = held.account;
    const [workspace] = await withTenantTx(workspaceId, () => tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, workspaceId)), tx);
    return { taken: false as const, secret, workspaceName: workspace!.name };
  });
}

/** What an emailed link would confirm, without using it: null when it is unknown, used or expired. */
export async function pendingLogin(secret: string): Promise<{ userId: string; email: string; passwordHash: string } | null> {
  if (!secret.startsWith(CONFIRM_PREFIX)) return null;
  const [row] = await getDb()
    .select()
    .from(partnerPeople)
    .where(and(eq(partnerPeople.pendingTokenHash, sha256Hex(secret)), gt(partnerPeople.pendingExpiresAt, new Date())));
  return row ? { userId: row.userId, email: row.pendingEmail!, passwordHash: row.pendingPasswordHash! } : null;
}

/**
 * Gives the person the login they asked for. The caller has checked the password. An address someone took meanwhile
 * fails on users_email_unique (409 email_taken) and changes nothing.
 */
export async function confirmOwnLogin(secret: string, userId: string): Promise<{ id: string; email: string; name: string }> {
  return getDb().transaction(async (tx) => {
    const held = await holdPerson(tx, userId);
    if (!held || held.person.pendingTokenHash !== sha256Hex(secret)) throw new AppError('link_invalid');
    assertOwnLogin(held);
    const [used] = await tx
      .update(partnerPeople)
      .set(NOTHING_PENDING)
      .where(and(eq(partnerPeople.id, held.person.id), eq(partnerPeople.pendingTokenHash, sha256Hex(secret))))
      .returning({ id: partnerPeople.id });
    if (!used) throw new AppError('link_invalid');
    const [user] = await tx
      .update(users)
      .set({ email: held.person.pendingEmail!, passwordHash: held.person.pendingPasswordHash!, emailVerifiedAt: new Date() })
      .where(eq(users.id, userId))
      .returning({ id: users.id, email: users.email, name: users.name });
    return user!;
  });
}
