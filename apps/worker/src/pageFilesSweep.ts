import { sql } from 'drizzle-orm';
import { getDb, rowsOf, withTenantTx } from '@kinote/db';
import { settlePageFiles } from '@kinote/core';

/** How often the worker lists the files of pages whose list is missing or old. */
export const PAGE_FILES_INTERVAL_MS = 60_000;
/** Pages opened in one transaction, and transactions for one workspace in one run: the rest waits for the next. */
const AT_ONCE = 50;
const ROUNDS = 10;

/** Lists which files pages show, for pages saved before Kinote kept that. Safe for several workers at once. Answers how many. */
export async function runPageFilesSweep(deps: { log: { error: (obj: object, msg: string) => void } }): Promise<number> {
  const tenants = rowsOf<{ id: string }>(await getDb().execute(sql`SELECT public.tenants_with_unlisted_pages() AS id`)).map((r) => r.id);
  let listed = 0;
  for (const tenantId of tenants) {
    try {
      for (let round = 0; round < ROUNDS; round++) {
        const n = await withTenantTx(tenantId, (tx) => settlePageFiles(tx, tenantId, { most: AT_ONCE }));
        listed += n;
        if (n < AT_ONCE) break;
      }
    } catch (err) {
      deps.log.error({ err, tenantId }, "listing the files of a workspace's pages failed");
    }
  }
  return listed;
}
