// Partners and their credentials: made by the server command (cli/partner.ts) and by the control plane
// (routes/internal.ts). Only a credential's hash is stored; the credential itself is returned once.
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { AppError, PARTNER_KEY } from '@kinote/contracts';
import { getDb, partnerCredentials, partnerEvents, partners, users, type DbTransaction } from '@kinote/db';
import { mintPartnerCredential } from '../auth/agentTokens.js';

export type PartnerRow = typeof partners.$inferSelect;

const SHOWN = {
  id: partnerCredentials.id,
  prefix: partnerCredentials.tokenPrefix,
  createdAt: partnerCredentials.createdAt,
  lastUsedAt: partnerCredentials.lastUsedAt,
  revokedAt: partnerCredentials.revokedAt,
};

export interface Credential {
  id: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

async function findPartner(tx: Pick<DbTransaction, 'select'>, key: string): Promise<PartnerRow | null> {
  const [row] = await tx.select().from(partners).where(eq(partners.key, key));
  return row ?? null;
}

export async function partnerByKey(key: string): Promise<PartnerRow> {
  const row = await findPartner(getDb(), key);
  if (!row) throw new Error(`there is no partner called ${key}`);
  return row;
}

/** One maker of a partner at a time, so two at once cannot both find it missing. */
const lockKey = (tx: DbTransaction, key: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`partner-key:${key}`}, 0))`);

/** Its service user owns its workspaces and can never sign in or receive mail. */
async function insertPartner(tx: DbTransaction, key: string, name: string): Promise<PartnerRow> {
  const [user] = await tx
    .insert(users)
    .values({ email: `partner-${key}@partners.invalid`, name, passwordHash: '!' })
    .returning({ id: users.id });
  const [partner] = await tx.insert(partners).values({ key, name, serviceUserId: user!.id }).returning();
  await tx.insert(partnerEvents).values({ partnerId: partner!.id, action: 'partner.create', outcome: 'ok' });
  return partner!;
}

async function insertCredential(tx: DbTransaction, partnerId: string): Promise<{ credential: Credential; token: string }> {
  const minted = mintPartnerCredential(partnerId);
  const [credential] = await tx
    .insert(partnerCredentials)
    .values({ partnerId, tokenHash: minted.hash, tokenPrefix: minted.prefix })
    .returning(SHOWN);
  await tx.insert(partnerEvents).values({ partnerId, credentialId: credential!.id, action: 'credential.issue', outcome: 'ok' });
  return { credential: credential!, token: minted.token };
}

/** A new partner; refused when the key is taken. */
export async function createPartner(key: string, name: string): Promise<PartnerRow> {
  if (!PARTNER_KEY.test(key)) throw new Error('a partner key is 2 to 40 lowercase letters, digits or dashes');
  if (!name.trim()) throw new Error('a partner needs a name');
  return getDb().transaction(async (tx) => {
    await lockKey(tx, key);
    if (await findPartner(tx, key)) throw new Error(`there is already a partner called ${key}`);
    return insertPartner(tx, key, name.trim());
  });
}

/** A new credential for an existing partner. `token` is returned this once and stored nowhere. */
export async function issueCredential(partnerKey: string): Promise<{ id: string; token: string }> {
  const partner = await partnerByKey(partnerKey);
  const { credential, token } = await getDb().transaction((tx) => insertCredential(tx, partner.id));
  return { id: credential.id, token };
}

/** The same, making the partner first when there is none; an existing one keeps its name. */
export async function issueCredentialFor(key: string, name: string): Promise<{ credential: Credential; token: string }> {
  return getDb().transaction(async (tx) => {
    await lockKey(tx, key);
    const partner = (await findPartner(tx, key)) ?? (await insertPartner(tx, key, name));
    return insertCredential(tx, partner.id);
  });
}

/** Newest first; none for a key nobody has used. */
export async function credentialsOf(partnerKey: string): Promise<Credential[]> {
  return getDb()
    .select(SHOWN)
    .from(partnerCredentials)
    .innerJoin(partners, eq(partners.id, partnerCredentials.partnerId))
    .where(eq(partners.key, partnerKey))
    .orderBy(desc(partnerCredentials.createdAt), desc(partnerCredentials.id));
}

/** Marks it revoked; null when it already was, or does not exist. */
async function stop(tx: DbTransaction, id: string): Promise<Credential | null> {
  const [row] = await tx
    .update(partnerCredentials)
    .set({ revokedAt: new Date() })
    .where(and(eq(partnerCredentials.id, id), isNull(partnerCredentials.revokedAt)))
    .returning({ ...SHOWN, partnerId: partnerCredentials.partnerId });
  if (!row) return null;
  const { partnerId, ...credential } = row;
  await tx.insert(partnerEvents).values({ partnerId, credentialId: id, action: 'credential.revoke', outcome: 'ok' });
  return credential;
}

/** Stops a credential at once. */
export async function revokeCredential(id: string): Promise<void> {
  if (!(await getDb().transaction((tx) => stop(tx, id)))) throw new Error(`there is no live credential ${id}`);
}

/** Stops one of this partner's credentials; stopping it again changes nothing. Any other id is not found. */
export async function revokeCredentialOf(partnerKey: string, id: string): Promise<Credential> {
  return getDb().transaction(async (tx) => {
    const [found] = await tx
      .select(SHOWN)
      .from(partnerCredentials)
      .innerJoin(partners, eq(partners.id, partnerCredentials.partnerId))
      .where(and(eq(partners.key, partnerKey), eq(partnerCredentials.id, id)))
      .for('update', { of: partnerCredentials });
    if (!found) throw new AppError('not_found', 'This partner has no such credential.');
    return (await stop(tx, id)) ?? found;
  });
}
