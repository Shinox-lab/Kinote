// Operator CLI for partners: the companies that open their clients' workspaces through /api/v1/partner.
//
//   docker compose exec api node_modules/.bin/tsx apps/api/src/cli/partner.ts create shinox "Shinox"
//   pnpm partner issue shinox          (outside Docker, with DATABASE_URL set)
//   pnpm partner list shinox
//   pnpm partner revoke <credential id>
//   pnpm partner restore shinox <external id>
//
// The control plane does the same from its console (docs/control-plane-api.md), all but `restore`.
// `issue` prints the credential once; only its hash is stored. Several can be live at once, so replace one by
// issuing the new one, moving the partner over, then revoking the old one.
import { closeDb, getDb, initDb, partnerEvents } from '@kinote/db';
import { loadConfig } from '@kinote/shared';
import { reopenAccount } from '../partner/accounts.js';
import { createPartner, credentialsOf, issueCredential, partnerByKey, revokeCredential } from '../partner/credentials.js';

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
    await partnerByKey(a);
    for (const c of await credentialsOf(a)) {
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
