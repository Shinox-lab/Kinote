import { sql } from 'drizzle-orm';
import { getDb, rowsOf } from '@kinote/db';
import { makeThumbnails, type Extractor } from '@kinote/core';
import type { ObjectStorage } from '@kinote/shared';

/** How often the worker makes small pictures of files that have none yet, and of how many. */
export const THUMBNAIL_INTERVAL_MS = 60_000;
const AT_ONCE = 5;

/**
 * Makes small pictures of files from before Kinote did, and of any whose own job was given up, newest first and slowly:
 * the extractor also reads new uploads. Answers how many were settled. Stops at the first that has to wait.
 */
export async function runThumbnailSweep(deps: {
  storage: ObjectStorage;
  extractor: Pick<Extractor, 'thumbnails'>;
  log: { error: (obj: object, msg: string) => void };
}): Promise<number> {
  const waiting = rowsOf<{ tenant_id: string; version_id: string }>(await getDb().execute(sql`SELECT * FROM public.versions_without_thumbnail(${AT_ONCE})`));
  let settled = 0;
  for (const { tenant_id: tenantId, version_id: versionId } of waiting) {
    try {
      await makeThumbnails({ tenantId, versionId }, deps);
      settled++;
    } catch (err) {
      deps.log.error({ err, tenantId, versionId }, 'small pictures of a file have to wait');
      break;
    }
  }
  return settled;
}
