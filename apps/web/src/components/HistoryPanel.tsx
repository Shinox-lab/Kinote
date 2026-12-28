import { useId, useState } from 'react';
import type { VersionListItem } from '@kinote/contracts';
import { api } from '../lib/api.js';
import { defaultComparison, publishedVersions, versionReasonLabel, versionStatusLabel, versionWho } from '../lib/history.js';
import { openPanel, usePanel } from '../lib/panel.js';
import { useComparison, usePageVersions, useRefresh } from '../lib/queries.js';
import { loadSession } from '../lib/session.js';
import { usePageView } from '../lib/usePageView.js';
import { canCreatePages } from '../lib/wiki.js';
import { ChangesList } from './ChangesList.js';
import { DiffView } from './DiffView.js';
import { When } from './When.js';
import { Button, ErrorNote, Loading, SelectField } from './ui.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';
import { tabPanel, Tabs } from './ui/Tabs.js';

const RESTORE = 'shrink-0 rounded-md border border-line bg-page px-2 py-1 text-xs font-medium text-fg hover:bg-hover max-md:min-h-11 max-md:px-3';

function VersionRow({
  version,
  reader,
  onRestore,
}: {
  version: VersionListItem;
  /** Someone who only reads isn't told how it went through review. */
  reader: boolean;
  onRestore?: () => void;
}) {
  const who = versionWho(version, loadSession()?.user.id ?? null);
  return (
    <li className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-semibold">Version {version.number}</span>
        {!reader && <span className="rounded-full bg-hover px-2 py-0.5 text-xs text-fg">{versionStatusLabel(version.status)}</span>}
        <span className="text-xs text-muted">{versionReasonLabel(version.reason)}</span>
      </div>
      <div className="flex items-center gap-2">
        <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-xs text-muted">
          <span>{who.name}</span>
          {who.isAgent && <span className="rounded border border-line px-1.5 text-[10px] uppercase tracking-wide text-muted">Agent</span>}
          <span aria-hidden="true">·</span>
          <When iso={version.createdAt} />
        </p>
        {onRestore && (
          <button type="button" className={RESTORE} onClick={onRestore} aria-label={`Restore version ${version.number}`}>
            Restore
          </button>
        )}
      </div>
      {!reader && version.reviewNote && <p className="text-xs text-fg">{version.reviewNote}</p>}
    </li>
  );
}

type Pair = { from: number; to: number };

/** Pick any two versions and show the block diff between them. */
function Compare({ pageId, versions, reader }: { pageId: string; versions: VersionListItem[]; reader: boolean }) {
  // Until the user picks, the pair follows the list (a restore adds a new latest version); a pick sticks.
  const [picked, setPicked] = useState<Pair | null>(null);
  const [submitted, setSubmitted] = useState<Pair | null>(null);
  const selected = picked ?? defaultComparison(versions);
  const shown = submitted ?? defaultComparison(versions);
  const { data: entries, error, isFetching } = useComparison(pageId, shown);
  if (!selected) return null;

  const options = versions.map((v) => ({ value: String(v.number), label: reader ? `Version ${v.number}` : `Version ${v.number} · ${versionStatusLabel(v.status)}` }));
  const same = selected.from === selected.to;
  // aria-disabled, not disabled: the button keeps focus while it is busy, so Escape and Tab keep working.
  const blocked = same || isFetching;

  return (
    <section aria-label="Compare versions" className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">Compare versions</h3>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!blocked && picked) setSubmitted(picked);
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <SelectField label="From" value={String(selected.from)} options={options} onChange={(v) => setPicked({ ...selected, from: Number(v) })} />
          <SelectField label="To" value={String(selected.to)} options={options} onChange={(v) => setPicked({ ...selected, to: Number(v) })} />
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" aria-disabled={blocked} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50">
            Compare
          </Button>
          {same && <span className="text-xs text-muted">Choose two different versions.</span>}
        </div>
      </form>
      <ErrorNote error={error} />
      {isFetching && !entries ? (
        <Loading what="comparison" />
      ) : (
        entries && shown && (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted">
              Version {shown.from} to version {shown.to}
            </p>
            <DiffView entries={entries} label={`Changes from version ${shown.from} to version ${shown.to}`} />
          </div>
        )
      )}
    </section>
  );
}

const VIEWS = [
  { value: 'versions', label: 'Versions' },
  { value: 'changes', label: 'Changes' },
] as const;

/**
 * A page's history: its versions, a compare of any two and (for editors) bringing one back, and what changed since search
 * last read it. Someone who only reads sees what was published.
 */
export function HistoryPanel({ pageId }: { pageId: string }) {
  const id = useId();
  const refresh = useRefresh();
  const { space, controls, changed } = usePageView(pageId);
  const { data, error, isPending } = usePageVersions(pageId, true);
  const [restoring, setRestoring] = useState<number | null>(null);
  const reader = !canCreatePages(space?.myRole ?? undefined);
  // The page colours its changed blocks while Changes is the tab in front.
  const panel = usePanel(pageId);
  const view = !reader && panel?.changes ? 'changes' : 'versions';
  const versions = data && (reader ? publishedVersions(data) : data);

  return (
    <div className="flex flex-col gap-4">
      {!reader && <Tabs quiet label="Page history views" id={id} tabs={VIEWS} tab={view} onTab={(next) => openPanel(pageId, 'history', { changes: next === 'changes' })} />}
      {view === 'changes' ? (
        <div {...tabPanel(id, 'changes')}>
          <ChangesList pageId={pageId} />
        </div>
      ) : (
        <div {...(reader ? {} : tabPanel(id, 'versions'))} className="flex flex-col gap-4">
          {isPending ? (
            <Loading what="history" />
          ) : error || !versions ? (
            <ErrorNote error={error} />
          ) : versions.length === 0 ? (
            <p className="text-sm text-muted">This page has no saved versions yet.</p>
          ) : (
            <>
              <ul aria-label="Versions" className="divide-y divide-line">
                {versions.map((v) => (
                  <VersionRow key={v.id} version={v} reader={reader} onRestore={controls?.restoreVersion ? () => setRestoring(v.number) : undefined} />
                ))}
              </ul>
              {versions.length >= 2 && <Compare pageId={pageId} versions={versions} reader={reader} />}
            </>
          )}
        </div>
      )}
      {restoring !== null && (
        <ConfirmDialog
          title={`Restore version ${restoring}?`}
          label={`Restore version ${restoring}`}
          run={async () => {
            await api.restoreVersion(pageId, restoring);
            void refresh('versions', pageId);
            changed();
          }}
          onClose={() => setRestoring(null)}
        >
          Its content comes back on the page as a new version. The versions there are stay.
        </ConfirmDialog>
      )}
    </div>
  );
}
