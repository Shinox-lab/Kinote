import { useMutation, useQuery } from '@tanstack/react-query';
import type { ExportView } from '@kinote/contracts';
import { api, apiUrl } from '../lib/api.js';
import { queryClient } from '../lib/queryClient.js';
import { loadSession } from '../lib/session.js';
import { Button, Card, ErrorNote } from './ui.js';

const active = (e: ExportView) => e.status === 'queued' || e.status === 'running';
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/** Settings -> Workspace (admins and owners): export the whole workspace as a zip, and download recent exports. */
export function ExportSection({ tenantId }: { tenantId: string }) {
  const selfId = loadSession()?.user.id ?? null;
  const key = ['t', tenantId, 'exports'];
  const list = useQuery({
    queryKey: key,
    queryFn: () => api.listExports(),
    staleTime: 0,
    // Watch a queued or running export until it ends.
    refetchInterval: (query) => (query.state.data?.some(active) ? 3000 : false),
  });
  const start = useMutation({
    mutationFn: () => api.startExport(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const download = useMutation({
    // A signed link, navigated to: the browser streams the zip to disk (a multi-GB zip must not sit in the tab).
    mutationFn: async (e: ExportView) => {
      const { url } = await api.exportLink(e.id);
      window.location.assign(apiUrl(url));
    },
  });
  const exports = list.data ?? [];
  const busy = start.isPending || exports.some(active);

  return (
    <Card title="Export workspace">
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          A zip of every space&apos;s pages, files and drawings, with pages as Markdown: open it as an Obsidian vault or
          import it into Notion. What still needs a place is included when it is yours, not when it is another member&apos;s. Only the admin who
          started an export can download it, for 7 days.
        </p>
        <ErrorNote error={start.error ?? list.error ?? download.error} />
        <div>
          <Button onClick={() => start.mutate()} disabled={busy}>
            Export workspace
          </Button>
        </div>
        {exports.length > 0 && (
          <ul className="flex flex-col divide-y divide-line text-sm" aria-label="Recent exports">
            {exports.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {day(e.created_at)} · {e.requested_by.name}
                </span>
                <ExportStatus
                  view={e}
                  mine={e.requested_by.id === selfId}
                  onDownload={() => download.mutate(e)}
                  downloading={download.isPending}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function ExportStatus({
  view,
  mine,
  onDownload,
  downloading,
}: {
  view: ExportView;
  /** Started by the signed-in admin: only they can download it (it holds their own unplaced things). */
  mine: boolean;
  onDownload: () => void;
  downloading: boolean;
}) {
  switch (view.status) {
    case 'queued':
      return <span className="text-muted">Waiting to start</span>;
    case 'running':
      return (
        <span className="text-muted">
          {view.progress.total > 0 ? `Exporting: ${view.progress.done} of ${view.progress.total}` : 'Exporting'}
        </span>
      );
    case 'ready':
      return (
        <span className="flex items-center gap-2">
          <span className="text-muted">Ready{view.expires_at ? `, available until ${day(view.expires_at)}` : ''}</span>
          {mine && (
            <Button variant="secondary" onClick={onDownload} disabled={downloading}>
              Download
            </Button>
          )}
        </span>
      );
    case 'failed':
      return <span className="text-danger">Failed: {view.error ?? 'Something went wrong.'}</span>;
    case 'expired':
      return <span className="text-muted">Expired</span>;
  }
}
