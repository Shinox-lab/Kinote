import { sql } from 'drizzle-orm';
import { getDb } from '@kinote/db';

/** How often the worker clears old rows of the changes feed (and once when it starts). */
export const CHANGES_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Clears changes no cursor can still need, of every workspace. Safe for several workers at once. Answers how many went. */
export async function pruneDocumentChanges(): Promise<number> {
  const res = await getDb().execute(sql`SELECT public.prune_document_changes() AS n`);
  return Number((res as unknown as { rows: Array<{ n: string | number }> }).rows[0]!.n);
}
