import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api.js';
import { useWorkspace } from './queries.js';
import { useObjectUrl } from './useObjectUrl.js';

/** The address of a version's small picture, once it is here; null for none (`versionId` null: it has none). */
export function useThumbnail(versionId: string | null, size: 320 | 640): string | null {
  const { tenant } = useWorkspace();
  const { data } = useQuery({
    queryKey: ['t', tenant.id, 'thumbnail', versionId, size],
    queryFn: () => api.versionThumbnail(versionId!, size),
    enabled: versionId !== null,
    staleTime: Infinity,
    retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status >= 400 && err.status < 500),
  });
  return useObjectUrl(data?.bytes, 'image/webp');
}
