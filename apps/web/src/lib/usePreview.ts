import { useNavigate, useRouter, useRouterState, useSearch } from '@tanstack/react-router';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The workspace's `?preview=<fileId>`: the file shown over the screen, if any. */
export function parsePreviewSearch(search: Record<string, unknown>): { preview?: string } {
  return typeof search.preview === 'string' && UUID.test(search.preview) ? { preview: search.preview.toLowerCase() } : {};
}

declare module '@tanstack/react-router' {
  interface HistoryStateUserFields {
    /** The step before this one is the same screen without the preview. */
    previewed?: true;
  }
}
declare module '@tanstack/history' {
  interface HistoryState {
    previewed?: true;
  }
}

/** What a link to a file in a list adds to the address it is on. */
export const previewLink = (id: string) => ({
  to: '.' as const,
  search: (prev: Record<string, unknown>) => ({ ...prev, preview: id }),
  state: { previewed: true as const },
  resetScroll: false,
});

/** The file shown over the screen, and how to go to another one or close it. Back closes it too. */
export function usePreview() {
  const { preview } = useSearch({ from: '/w/$tenantSlug' });
  const previewed = useRouterState({ select: (s) => s.location.state.previewed });
  const navigate = useNavigate();
  const router = useRouter();
  return {
    previewId: preview,
    // Going through files leaves one step to go back over, not one for each.
    show: (id: string) => void navigate({ ...previewLink(id), replace: true, state: previewed ? { previewed } : {} }),
    close: () => {
      if (previewed) router.history.back();
      else void navigate({ to: '.', search: (prev: Record<string, unknown>) => ({ ...prev, preview: undefined }), replace: true, resetScroll: false });
    },
  };
}
