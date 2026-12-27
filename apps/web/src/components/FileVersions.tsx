import type { SpaceRole } from '@kinote/contracts';
import { useMutation } from '@tanstack/react-query';
import { api, errorMessage } from '../lib/api.js';
import { useFileVersions, useRefresh, useWorkspace } from '../lib/queries.js';
import { formatBytes } from '../lib/fileUi.js';
import { versionReasonLabel, versionStatusLabel, versionWho, whenLabel } from '../lib/history.js';
import { loadSession } from '../lib/session.js';
import { DocumentLink } from './DocumentLink.js';
import { ErrorNote, Loading } from './ui.js';
import { useToast } from './ui/toast.js';

/**
 * A file's versions, newest first. Editors open any of them; everyone else sees the
 * list but only the published (indexed) version has a link, since the server shows
 * no other version's bytes to them.
 */
export function FileVersions({
  fileId,
  role,
  shownId,
  canRestore = false,
}: {
  fileId: string;
  role: SpaceRole | null;
  /** The version the screen is showing now. */
  shownId: string | null;
  /** An earlier one can be made the newest again. */
  canRestore?: boolean;
}) {
  const { tenant } = useWorkspace();
  const { data: versions, error, isPending } = useFileVersions(fileId);
  const selfId = loadSession()?.user.id ?? null;
  const refresh = useRefresh();
  const toast = useToast();
  const restore = useMutation({
    mutationFn: (number: number) => api.restoreFileVersion(fileId, number),
    onSuccess: ({ version }, number) => toast.show({ text: `Version ${number} is back, as version ${version.number}.` }),
    onError: (err) => toast.show({ text: errorMessage(err), bad: true }),
    onSettled: () => {
      for (const part of ['file', 'contents', 'tree', 'reviews', 'updates']) void refresh(part);
    },
  });
  const editor = role === 'editor' || role === 'reviewer' || role === 'admin';

  if (isPending) return <Loading what="versions" />;
  if (error) return <ErrorNote error={error} />;
  return (
    <ol aria-label="Versions" className="flex flex-col divide-y divide-line">
      {versions.map((v) => {
        const who = versionWho(v, selfId);
        const openable = editor || v.status === 'indexed';
        const current = v.id === shownId;
        return (
          <li key={v.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-sm">
            {openable ? (
              <DocumentLink
                tenantSlug={tenant.slug}
                kind="file"
                id={fileId}
                version={v.id}
                className="font-medium text-accent-text hover:underline"
              >
                {`Version ${v.number}`}
              </DocumentLink>
            ) : (
              <span className="font-medium">{`Version ${v.number}`}</span>
            )}
            {current && <span className="rounded border border-line px-1.5 text-[10px] uppercase tracking-wide text-muted">Showing</span>}
            <span className="text-muted">
              {versionStatusLabel(v.status)} · {versionReasonLabel(v.reason)} · {who.name} · {formatBytes(v.sizeBytes)} ·{' '}
              <time dateTime={v.createdAt}>{whenLabel(v.createdAt)}</time>
            </span>
            {canRestore && v !== versions[0] && (
              <button
                type="button"
                aria-label={`Bring back version ${v.number}`}
                disabled={restore.isPending}
                className="text-sm font-medium text-accent-text hover:underline disabled:opacity-50 max-md:min-h-11"
                onClick={() => restore.mutate(v.number)}
              >
                Bring back
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
