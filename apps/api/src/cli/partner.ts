// Operator CLI for partners: the companies that open their clients' workspaces through /api/v1/partner.
//
//   docker compose exec api node_modules/.bin/tsx apps/api/src/cli/partner.ts create shinox "Shinox"
//   pnpm partner issue shinox          (outside Docker, with DATABASE_URL set)
//   pnpm partner list shinox
//   pnpm partner revoke <credential id>
//   pnpm partner restore shinox <external id>
//
// `issue` prints the credential once; only its hash is stored. Several can be live at once, so replace one by
// issuing the new one, moving the partner over, then revoking the old one.
import { and, desc, eq, isNull } from 'drizzle-orm';
import { closeDb, getDb, initDb, partnerCredentials, partnerEvents, partners, users } from '@kinote/db';
import { loadConfig } from '@kinote/shared';
import { mintPartnerCredential } from '../auth/agentTokens.js';
import { reopenAccount } from '../partner/accounts.js';

const KEY = /^[a-z0-9-]{2,40}$/;

type PartnerRow = typeof partners.$inferSelect;

async function partnerByKey(key: string): Promise<PartnerRow> {
  const [row] = await getDb().select().from(partners).where(eq(partners.key, key));
  if (!row) throw new Error(`there is no partner called ${key}`);
  return row;
}

/** A new partner with its service user, who owns its workspaces and can never sign in or receive mail. */
export async function createPartner(key: string, name: string): Promise<PartnerRow> {
  if (!KEY.test(key)) throw new Error('a partner key is 2 to 40 lowercase letters, digits or dashes');
  if (!name.trim()) throw new Error('a partner needs a name');
  return getDb().transaction(async (tx) => {
    const [taken] = await tx.select({ id: partners.id }).from(partners).where(eq(partners.key, key));
    if (taken) throw new Error(`there is already a partner called ${key}`);
    const [user] = await tx
      .insert(users)
      .values({ email: `partner-${key}@partners.invalid`, name: name.trim(), passwordHash: '!' })
      .returning({ id: users.id });
    const [partner] = await tx.insert(partners).values({ key, name: name.trim(), serviceUserId: user!.id }).returning();
    await tx.insert(partnerEvents).values({ partnerId: partner!.id, action: 'partner.create', outcome: 'ok' });
    return partner!;
  });
}

/** A new credential for the partner. `token` is returned this once and stored nowhere. */
export async function issueCredential(partnerKey: string): Promise<{ id: string; token: string }> {
  const partner = await partnerByKey(partnerKey);
  const minted = mintPartnerCredential(partner.id);
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .insert(partnerCredentials)
      .values({ partnerId: partner.id, tokenHash: minted.hash, tokenPrefix: minted.prefix })
      .returning({ id: partnerCredentials.id });
    await tx.insert(partnerEvents).values({ partnerId: partner.id, credentialId: row!.id, action: 'credential.issue', outcome: 'ok' });
    return { id: row!.id, token: minted.token };
  });
}

/** Stops a credential at once. */
export async function revokeCredential(id: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [row] = await tx
      .update(partnerCredentials)
      .set({ revokedAt: new Date() })
      .where(and(eq(partnerCredentials.id, id), isNull(partnerCredentials.revokedAt)))
      .returning({ partnerId: partnerCredentials.partnerId });
    if (!row) throw new Error(`there is no live credential ${id}`);
    await tx.insert(partnerEvents).values({ partnerId: row.partnerId, credentialId: id, action: 'credential.revoke', outcome: 'ok' });
  });
}

export async function listCredentials(partnerKey: string) {
  const partner = await partnerByKey(partnerKey);
  return getDb()
    .select({
      id: partnerCredentials.id,
      prefix: partnerCredentials.tokenPrefix,
      createdAt: partnerCredentials.createdAt,
      lastUsedAt: partnerCredentials.lastUsedAt,
      revokedAt: partnerCredentials.revokedAt,
    })
    .from(partnerCredentials)
    .where(eq(partnerCredentials.partnerId, partner.id))
    .orderBy(desc(partnerCredentials.createdAt));
}

/** Brings a closed account back while its content is still kept. The partner then asks for a new key. */
export async function restoreAccount(partnerKey: string, externalId: string): Promise<void> {
  const partner = await partnerByKey(partnerKey);
  const id = externalId.toLowerCase();
  await getDb().transaction(async (tx) => {
    const { workspaceId } = await reopenAccount(tx, partner.id, id);
    await tx.insert(partnerEvents).values({ partnerId: partner.id, action: 'account.restore', externalId: id, workspaceId, outcome: 'ok' });
  });
}

const USAGE = 'usage: partner create <key> <name> | issue <key> | list <key> | revoke <credential id> | restore <key> <external id>';

async function run(command: string | undefined, args: string[]): Promise<void> {
  const [a, b] = args;
  if (command === 'create' && a && b) {
    const partner = await createPartner(a, b);
    console.log(`Partner ${partner.key} (${partner.id}). Next: partner issue ${partner.key}`);
  } else if (command === 'issue' && a) {
    const credential = await issueCredential(a);
    console.log(credential.token);
    console.log(`Credential ${credential.id}. It is shown this once: hand it over privately, never in a chat or a repository.`);
  } else if (command === 'list' && a) {
    for (const c of await listCredentials(a)) {
      const state = c.revokedAt ? `revoked ${c.revokedAt.toISOString()}` : 'live';
      console.log(`${c.id}  ${c.prefix}…  made ${c.createdAt.toISOString()}  last used ${c.lastUsedAt?.toISOString() ?? 'never'}  ${state}`);
    }
  } else if (command === 'revoke' && a) {
    await revokeCredential(a);
    console.log(`Credential ${a} no longer works.`);
  } else if (command === 'restore' && a && b) {
    await restoreAccount(a, b);
    console.log(`Account ${b} is back. Its old keys stay revoked: ${a} asks for a new one.`);
  } else {
    throw new Error(USAGE);
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  initDb({ url: config.DATABASE_URL });
  try {
    await run(process.argv[2], process.argv.slice(3));
  } finally {
    await closeDb();
  }
}

// Run only as a script, not when a test imports it.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((err: unknown) => {
    console.error('partner failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
