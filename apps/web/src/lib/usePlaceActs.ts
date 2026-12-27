import { useNavigate } from '@tanstack/react-router';
import type { SpaceResponse } from '@kinote/contracts';
import type { itemMenu } from './itemMenu.js';
import { useWorkspace } from './queries.js';
import { canCreatePages } from './wiki.js';

/** What a menu offers about the place a screen shows: searching its space, and capturing into it. */
export function usePlaceActs(space: SpaceResponse | undefined, pageId?: string): Pick<Parameters<typeof itemMenu>[0], 'capture' | 'search'> {
  const { tenant, partnerSignIn } = useWorkspace();
  const navigate = useNavigate();
  if (!space || space.kind === 'inbox') return {};
  const params = { tenantSlug: tenant.slug };
  const canCapture = !partnerSignIn && space.archivedAt === null && canCreatePages(space.myRole ?? undefined);
  return {
    search: () => void navigate({ to: '/w/$tenantSlug/search', params, search: { space: space.id } }),
    capture: canCapture && (() => void navigate({ to: '/w/$tenantSlug/capture', params, search: pageId ? { page: pageId } : { space: space.id } })),
  };
}
