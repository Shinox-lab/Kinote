import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { SpaceResponse } from '@kinote/contracts';
import { api } from '../../lib/api.js';
import { slugify } from '../../lib/console.js';
import { realSpaces } from '../../lib/places.js';
import { useArchivedSpaces, useRefresh, useSpaces } from '../../lib/queries.js';
import { useReportUnsaved, useSettingsPane, type OnUnsaved } from '../../lib/useSettingsPane.js';
import { BookIcon } from '../../components/icons.js';
import { DemoSeedCard } from '../../components/DemoSeedCard.js';
import { SpaceCard } from '../../components/SpaceCard.js';
import { Button, Checkbox, ErrorNote, Loading, TextField } from '../../components/ui.js';

function CreateSpaceForm({ onCreated, onUnsaved }: { onCreated: (space: SpaceResponse) => void; onUnsaved: OnUnsaved }) {
  const refresh = useRefresh();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [reviewRequired, setReviewRequired] = useState(false);
  const [allowSelfApproval, setAllowSelfApproval] = useState(false);
  useReportUnsaved(name.trim() !== '' || slug.trim() !== '', onUnsaved);

  const create = useMutation({
    mutationFn: () =>
      api.createSpace({
        name,
        slug,
        review_required: reviewRequired,
        allow_self_approval: allowSelfApproval,
        quiet_seconds: 120,
        human_protection_seconds: 300,
      }),
    onSuccess: (space) => {
      setName('');
      setSlug('');
      setSlugEdited(false);
      void refresh('spaces');
      onCreated(space);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <h2 className="text-base font-semibold text-fg">Create a space</h2>
      <div className="flex flex-col gap-3">
        <TextField
          label="Name"
          value={name}
          onChange={(value) => {
            setName(value);
            if (!slugEdited) setSlug(slugify(value));
          }}
          required
        />
        <TextField
          label="Address"
          value={slug}
          onChange={(value) => {
            setSlug(value);
            setSlugEdited(true);
          }}
          pattern="[a-z0-9\-]+"
          hint="What its links end in: lowercase letters, numbers and dashes."
          required
        />
      </div>
      <Checkbox label="Changes need review" checked={reviewRequired} onChange={setReviewRequired} />
      <Checkbox
        label="Reviewers may approve their own changes"
        checked={allowSelfApproval}
        onChange={setAllowSelfApproval}
      />
      <ErrorNote error={create.error} />
      <Button type="submit" disabled={create.isPending || name.trim() === '' || slug.trim() === ''}>
        Create space
      </Button>
    </form>
  );
}

/** `/w/$tenantSlug/admin/spaces`: rows of spaces, and the selected space's settings in a docked pane. */
export function SpacesPage() {
  const { data: all, error, isPending } = useSpaces();
  const { data: archived = [] } = useArchivedSpaces();
  const live = all && realSpaces(all);
  const spaces = live && [...live, ...archived];
  const { current, creating, choose, create, made, onUnsaved, question, beside } = useSettingsPane(spaces);

  return (
    <div className="flex flex-col gap-4">
      {question}
      <DemoSeedCard />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {live?.length ?? 0} {live?.length === 1 ? 'space' : 'spaces'}
          {archived.length > 0 && `, ${archived.length} archived`}
        </p>
        <Button onClick={create} disabled={creating}>
          New space
        </Button>
      </div>
      <ErrorNote error={error} />
      {isPending ? (
        <Loading what="spaces" />
      ) : (
        <div className="grid gap-5 min-[1200px]:grid-cols-[220px_minmax(0,1fr)] min-[1200px]:items-start">
          <ul aria-label="Spaces" className="flex flex-col">
            {spaces?.map((space) => {
              const active = space.id === current?.id;
              return (
                <li key={space.id} className="border-b border-line last:border-0">
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => choose(space.id)}
                    className={`flex w-full items-center gap-3 rounded-md px-2 py-3 text-left ${
                      active ? 'bg-active' : 'hover:bg-hover'
                    }`}
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center text-base text-muted">
                      <BookIcon />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{space.name}</span>
                      <span className="block truncate text-xs text-muted">
                        /{space.slug}
                        {space.reviewRequired && <span className="text-warn-text"> · Review required</span>}
                        {space.archivedAt !== null && ' · Archived'}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {beside(
            creating ? 'Create a space' : 'Space settings',
            creating ? (
              <CreateSpaceForm
                onUnsaved={onUnsaved}
                onCreated={(space) => made(space.id)}
              />
            ) : current ? (
              <SpaceCard key={current.id} space={current} onUnsaved={onUnsaved} />
            ) : null
          )}
        </div>
      )}
    </div>
  );
}
