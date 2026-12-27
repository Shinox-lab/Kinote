import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { SpaceResponse } from '@kinote/contracts';
import { api } from '../lib/api.js';
import { Link } from '@tanstack/react-router';
import { useGrants, useRefresh, useWorkspace } from '../lib/queries.js';
import { useReportUnsaved, type OnUnsaved } from '../lib/useSettingsPane.js';
import { Avatar, Button, Checkbox, ErrorNote, TextField } from './ui.js';
import { useToast } from './ui/toast.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';
import { SpaceGrants } from './SpaceGrants.js';

/** One space in the admin list: rename, review settings, archive and restore, and its grants. */
export function SpaceCard({ space, onUnsaved }: { space: SpaceResponse; onUnsaved: OnUnsaved }) {
  const refresh = useRefresh();
  const { tenant } = useWorkspace();
  const { data: grants } = useGrants(space.id);
  const [name, setName] = useState(space.name);
  const [showGrants, setShowGrants] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const archived = space.archivedAt !== null;
  const toast = useToast();
  useReportUnsaved(!archived && name.trim() !== space.name, onUnsaved);

  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateSpace>[1]) => api.updateSpace(space.id, patch),
    onSettled: async (_saved, error) => {
      await refresh('spaces');
      // Said once the form knows it too, so that leaving right after does not ask.
      if (!error) toast.show({ text: 'Saved' });
    },
  });
  const restore = useMutation({
    mutationFn: () => api.restoreSpace(space.id),
    onSuccess: () => toast.show({ text: `${space.name} is back` }),
    onSettled: () => refresh('spaces'),
  });

  return (
    <section aria-label={`Settings for ${space.name}`} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-fg">{space.name}</h2>
          {space.reviewRequired && (
            <span className="rounded-full bg-warn-bg px-2 py-0.5 text-xs text-warn-text">Review required</span>
          )}
          {archived && <span className="rounded-full bg-hover px-2 py-0.5 text-xs text-fg">Archived</span>}
        </div>
        <p className="text-xs text-muted">Address /{space.slug}</p>
      </div>
      {archived && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 text-sm text-muted">Only workspace admins see it. Restore it to open it again for everyone it is shared with, as it was.</p>
          <Button variant="secondary" disabled={restore.isPending} onClick={() => restore.mutate()}>
            Restore space
          </Button>
          <ErrorNote error={restore.error} />
        </div>
      )}
      {!archived && (
        <>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              update.mutate({ name: name.trim() });
            }}
          >
            <div className="min-w-56 flex-1">
              <TextField label="Name" value={name} onChange={setName} required />
            </div>
            <Button type="submit" variant="secondary" disabled={update.isPending || name.trim() === '' || name.trim() === space.name}>
              Save
            </Button>
          </form>

          <fieldset className="flex flex-col gap-3 border-t border-line pt-4">
            <legend className="mb-1 float-left w-full text-sm font-semibold text-fg">Review</legend>
            <Checkbox
              label="Changes need review"
              hint="Edits stay out of search until a reviewer approves them."
              checked={(update.isPending ? update.variables.review_required : undefined) ?? space.reviewRequired}
              disabled={update.isPending}
              onChange={(review_required) => update.mutate({ review_required })}
            />
            <Checkbox
              label="Reviewers may approve their own changes"
              hint="Off means a second person must approve."
              checked={(update.isPending ? update.variables.allow_self_approval : undefined) ?? space.allowSelfApproval}
              disabled={update.isPending}
              onChange={(allow_self_approval) => update.mutate({ allow_self_approval })}
            />
          </fieldset>

            <div className="flex flex-col gap-3 border-t border-line pt-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <h3 className="text-sm font-semibold text-fg">Access</h3>
                  <p className="text-xs text-muted">
                    {grants === undefined
                      ? 'Who can read, write and review here.'
                      : grants.length === 0
                        ? 'Only workspace owners and admins so far.'
                        : `${grants.length} ${grants.length === 1 ? 'grant' : 'grants'}, plus workspace owners and admins.`}{' '}
                    <Link
                      to="/w/$tenantSlug/admin/roles"
                      params={{ tenantSlug: tenant.slug }}
                      className="font-medium text-accent-text hover:underline"
                    >
                      What can each role do?
                    </Link>
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {!showGrants && grants && grants.length > 0 && (
                    <span aria-hidden="true" className="flex -space-x-2">
                      {grants.slice(0, 4).map((g) => (
                        <span key={`${g.principalType}:${g.principalId}`} className="rounded-full ring-2 ring-surface">
                          <Avatar name={g.principalName} id={g.principalId} kind={g.principalType} />
                        </span>
                      ))}
                    </span>
                  )}
                  <Button variant="secondary" aria-expanded={showGrants} onClick={() => setShowGrants(!showGrants)}>
                    {showGrants ? 'Hide access' : 'Manage access'}
                  </Button>
                </div>
              </div>
              {showGrants && <SpaceGrants spaceId={space.id} />}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <div>
                <h3 className="text-sm font-semibold text-fg">Archive this space</h3>
                <p className="text-xs text-muted">Hides it from everyone but workspace admins.</p>
              </div>
              <Button variant="danger" onClick={() => setConfirmArchive(true)}>
                Archive space
              </Button>
              {confirmArchive && (
                <ConfirmDialog
                  title={`Archive “${space.name}”?`}
                  label="Archive space"
                  run={() => api.archiveSpace(space.id).finally(() => refresh('spaces'))}
                  onClose={() => setConfirmArchive(false)}
                >
                  Everyone but workspace admins stops seeing it and what is in it. Nothing is erased, and you can restore it here.
                </ConfirmDialog>
              )}
            </div>
          <ErrorNote error={update.error} />
        </>
      )}
    </section>
  );
}
