import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import type { NeedsPlaceResponse } from '@kinote/contracts';
import { captureText } from '../lib/capture.js';
import { changedWhen } from '../lib/drive.js';
import { useNeedsPlace, useWorkspace } from '../lib/queries.js';
import { useContentsActions } from '../lib/useContentsActions.js';
import { DocumentLink } from './DocumentLink.js';
import { ItemIcon } from './drive/ItemIcon.js';
import { Button } from './ui.js';

type Item = NeedsPlaceResponse['items'][number];
const FIRST = 5;
const CHECK = 'size-4 shrink-0 accent-[var(--accent)]';

/** The person's own things that are in no space yet: each gets a place or goes to Trash. Nothing is shown when there are none. */
export function NeedsPlace() {
  const { tenant } = useWorkspace();
  const { data } = useNeedsPlace();
  const actions = useContentsActions();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  if (!data || data.total + data.fromCapture === 0) return null;

  const shown = all ? data.items : data.items.slice(0, FIRST);
  // What has gone since it was picked is not picked any more.
  const chosen = data.items.filter((i) => picked.has(i.id));
  const place = (items: Item[]) => actions.askMove(items, { spaceId: items[0]!.spaceId, parentId: null, folder: null }, () => setPicked(new Set()));
  const remove = (items: Item[]) => actions.remove(items, { spaceId: items[0]!.spaceId, parentId: null, folder: null }, () => setPicked(new Set()));
  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section aria-labelledby="home-needs-place" className="flex flex-col gap-2">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="home-needs-place" className="text-xs font-medium uppercase tracking-wide text-muted">
          Needs a place <span className="font-normal normal-case tracking-normal">{data.total + data.fromCapture}</span>
        </h2>
        {chosen.length > 0 && (
          <div role="toolbar" aria-label="Selected items" className="ml-auto flex items-center gap-2">
            <span role="status" className="text-sm font-medium">
              {chosen.length} selected
            </span>
            <Button onClick={() => place(chosen)}>Choose a place</Button>
            <Button variant="secondary" onClick={() => remove(chosen)}>
              Delete
            </Button>
          </div>
        )}
      </div>
      {data.items.length > 0 && (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
          {shown.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <label className="flex items-center max-md:min-h-11 max-md:min-w-8">
                <input type="checkbox" aria-label={`Select ${item.title}`} checked={picked.has(item.id)} onChange={() => toggle(item.id)} className={CHECK} />
              </label>
              <ItemIcon item={item} />
              <div className="min-w-0 flex-1">
                <DocumentLink tenantSlug={tenant.slug} kind={item.kind} id={item.id} className="block truncate text-sm font-medium text-fg hover:underline">
                  {item.title}
                </DocumentLink>
                <p className="truncate text-xs text-muted">{item.reason ? captureText(item.reason) : `Added ${changedWhen(item.changedAt)}`}</p>
              </div>
              <div className="flex gap-1 max-md:w-full max-md:pl-11">
                <button
                  type="button"
                  aria-label={`Choose a place for ${item.title}`}
                  onClick={() => place([item])}
                  className="rounded-md px-2 py-1 text-sm font-medium text-accent-text hover:bg-hover max-md:min-h-11"
                >
                  Choose a place
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${item.title}`}
                  onClick={() => remove([item])}
                  className="rounded-md px-2 py-1 text-sm text-muted hover:bg-hover hover:text-fg max-md:min-h-11"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!all && data.items.length > FIRST && (
        <button type="button" onClick={() => setAll(true)} className="self-start px-2 py-1 text-xs font-medium text-accent-text hover:underline">
          Show all {data.items.length}
        </button>
      )}
      {all && data.total > data.items.length && <p className="px-2 text-xs text-muted">The newest {data.items.length} are shown. The rest follow once these have a place.</p>}
      {data.fromCapture > 0 && (
        <Link
          to="/w/$tenantSlug/capture"
          params={{ tenantSlug: tenant.slug }}
          hash="needs-home"
          className="self-start rounded-md px-2 py-1 text-sm font-medium text-accent-text hover:underline"
        >
          {data.fromCapture === 1 ? 'One thing' : `${data.fromCapture} things`} you captured {data.fromCapture === 1 ? 'needs' : 'need'} a page or folder. Open Capture
        </Link>
      )}
    </section>
  );
}
