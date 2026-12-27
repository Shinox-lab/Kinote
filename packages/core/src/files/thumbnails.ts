import { and, eq } from 'drizzle-orm';
import { versions, withTenantTx } from '@kinote/db';
import { AppError } from '@kinote/contracts';
import type { ObjectStorage } from '@kinote/shared';
import { THUMBNAIL_SIZES, THUMBNAIL_TYPES, type Extractor, type Thumbnails, type ThumbnailSize } from './extractor.js';
import { fileObjectPath } from './versions.js';

export const thumbnailName = (size: ThumbnailSize) => `thumb-${size}.webp` as const;

/**
 * Makes the small pictures of a file version and keeps them beside it. Only the version's `thumbnail` changes, never its
 * status: a file without them is as good as any. Throws while the extractor (or storage) is away, so it can be tried later.
 */
export async function makeThumbnails(
  { tenantId, versionId }: { tenantId: string; versionId: string },
  deps: { storage: ObjectStorage; extractor: Pick<Extractor, 'thumbnails'> }
): Promise<'ready' | 'none'> {
  const mine = and(eq(versions.tenantId, tenantId), eq(versions.id, versionId));
  const [ver] = await withTenantTx(tenantId, (tx) =>
    tx.select({ documentId: versions.documentId, objectKey: versions.objectKey, mimeType: versions.mimeType, thumbnail: versions.thumbnail }).from(versions).where(mine)
  );
  if (!ver) throw new AppError('version_not_found');
  if (ver.thumbnail) return ver.thumbnail;

  const type = THUMBNAIL_TYPES[ver.mimeType ?? ''];
  const made = type && ver.objectKey ? await madeOf(tenantId, ver.objectKey, type, deps) : null;
  if (made) {
    for (const size of THUMBNAIL_SIZES) {
      await deps.storage.put(tenantId, fileObjectPath(ver.documentId, versionId, thumbnailName(size)), made[size], 'image/webp');
    }
  }
  const thumbnail = made ? 'ready' : 'none';
  await withTenantTx(tenantId, (tx) => tx.update(versions).set({ thumbnail }).where(mine));
  return thumbnail;
}

async function madeOf(tenantId: string, objectKey: string, type: string, deps: Parameters<typeof makeThumbnails>[1]): Promise<Thumbnails | null> {
  let stream;
  try {
    ({ stream } = await deps.storage.getStream(tenantId, objectKey));
  } catch (err) {
    // The file itself is gone from storage: there is nothing to make them of, now or later.
    if (err instanceof AppError && err.code === 'document_not_found') return null;
    throw err;
  }
  try {
    return await deps.extractor.thumbnails({ body: stream, type });
  } finally {
    stream.destroy();
  }
}
