import { useId, type ReactNode } from 'react';
import { stateWord } from '../lib/drive.js';
import { fileType } from '../lib/fileType.js';
import { formatBytes } from '../lib/fileUi.js';
import { versionWho } from '../lib/history.js';
import { closePanel, openPanel, PANEL_TAB_LABEL, panelTabs, usePanel } from '../lib/panel.js';
import { useContents, useFileVersions, usePage, useSpaces, useUsedOn, useWorkspace } from '../lib/queries.js';
import { loadSession } from '../lib/session.js';
import type { ApiThreadStore } from '../lib/threadStore.js';
import { useFileView } from '../lib/useFileView.js';
import { CommentsPanel } from './CommentsPanel.js';
import { DocumentLink } from './DocumentLink.js';
import { FileTypeTile } from './FileTypeTile.js';
import { FileVersions } from './FileVersions.js';
import { HistoryPanel } from './HistoryPanel.js';
import { PageIcon } from './icons.js';
import { SidePanel } from './SidePanel.js';
import { ErrorNote, Loading } from './ui.js';
import { tabPanel, Tabs } from './ui/Tabs.js';
import { WhatSearchReads } from './WhatSearchReads.js';
import { When } from './When.js';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5">
      <dt className="w-20 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** The pages that show it in their text. Nothing at all when there are none. */
function ShownOn({ id }: { id: string }) {
  const { tenant } = useWorkspace();
  const { data } = useUsedOn(id);
  if (!data || (data.count === 0 && !data.hidden)) return null;
  const more = data.count - data.pages.length;
  return (
    <Fact label="Shown on">
      <ul aria-label="Shown on" className="flex flex-col gap-1">
        {data.pages.map((p) => (
          <li key={p.id}>
            <DocumentLink tenantSlug={tenant.slug} kind="page" id={p.id} className="text-accent-text hover:underline">
              {p.title}
            </DocumentLink>
            <span className="text-muted"> in {p.spaceName}</span>
          </li>
        ))}
        {more > 0 && <li className="text-muted">and {more === 1 ? '1 more page' : `${more} more pages`}</li>}
        {data.hidden && <li className="text-muted">{data.count > 0 ? "and pages you can't see" : "Pages you can't see"}</li>}
      </ul>
    </Fact>
  );
}

/** What the list it is in knows of it, and where that list is. */
function useInFolder(id: string, place: { spaceId: string; parentId: string | null; archivedAt: string | null } | undefined) {
  const { data: spaces = [] } = useSpaces();
  const { data: folder } = useContents(place?.spaceId, place?.parentId ?? null, { enabled: place?.archivedAt === null });
  const space = spaces.find((s) => s.id === place?.spaceId);
  return { item: folder?.items.find((i) => i.id === id), where: space && [space.name, ...(folder?.path ?? []).map((p) => p.title)].join(' › ') };
}

function PageFacts({ id }: { id: string }) {
  const { data: page, error } = usePage(id);
  const { item, where } = useInFolder(id, page);
  if (!page) return error ? <ErrorNote error={error} /> : <Loading what="details" />;
  return (
    <dl>
      {where && <Fact label="In">{where}</Fact>}
      <Fact label="Type">{page.collection ? 'Table' : item && !item.hasText ? 'Folder' : 'Page'}</Fact>
      {item && item.itemsInside > 0 && <Fact label="Inside">{item.itemsInside === 1 ? '1 item' : `${item.itemsInside} items`}</Fact>}
      {item && stateWord(item.state) && <Fact label="State">{stateWord(item.state)}</Fact>}
      {item && (
        <Fact label="Changed">
          <When iso={item.changedAt} />
          {item.changedBy && ` by ${item.changedBy}`}
        </Fact>
      )}
    </dl>
  );
}

function FileFacts({ id, shownId }: { id: string; shownId?: string | null }) {
  const { file, error, controls } = useFileView(id);
  const { data: versions } = useFileVersions(id);
  const { item, where } = useInFolder(id, file);
  if (!file) return error ? <ErrorNote error={error} /> : <Loading what="details" />;
  const selfId = loadSession()?.user.id ?? null;
  const first = versions?.at(-1);
  const newest = file.latestVersion ?? file.publishedVersion;
  const size = item?.sizeBytes ?? newest?.sizeBytes ?? null;
  const read = shownId ?? file.latestVersion?.id;
  return (
    <>
      <dl>
        {where && <Fact label="In">{where}</Fact>}
        <Fact label="Type">{fileType(file.title, newest?.mimeType).label}</Fact>
        {size !== null && <Fact label="Size">{formatBytes(size)}</Fact>}
        {item && stateWord(item.state) && <Fact label="State">{stateWord(item.state)}</Fact>}
        {first && (
          <Fact label="Added">
            <When iso={first.createdAt} /> by {versionWho(first, selfId).name}
          </Fact>
        )}
        {item && (
          <Fact label="Changed">
            <When iso={item.changedAt} />
            {item.changedBy && ` by ${item.changedBy}`}
          </Fact>
        )}
        <ShownOn id={id} />
      </dl>
      {controls?.chunks && file.archivedAt === null && read && <WhatSearchReads key={read} versionId={read} />}
    </>
  );
}

function FileHistory({ id, shownId }: { id: string; shownId?: string | null }) {
  const { role, controls } = useFileView(id);
  return <FileVersions fileId={id} role={role} shownId={shownId ?? null} canRestore={controls?.replace ?? false} />;
}

/**
 * The panel on the right for one page or file: Details, Comments (where its text is on the screen) and History, one at a
 * time. Nothing while it is closed, or open for something else.
 */
export function ItemPanel({ id, kind, title, comments, shownId }: { id: string; kind: 'page' | 'file'; title: string; comments?: { store: ApiThreadStore; canEdit: boolean }; shownId?: string | null }) {
  const panel = usePanel(id);
  const ids = useId();
  if (!panel) return null;
  const tabs = panelTabs(comments !== undefined);
  const tab = tabs.includes(panel.tab) ? panel.tab : 'details';
  return (
    <SidePanel title={title} icon={kind === 'file' ? <FileTypeTile name={title} size={20} /> : <PageIcon />} label={`About ${title}`} onClose={closePanel}>
      <div className="px-4 pt-1">
        <Tabs label="About it" id={ids} tabs={tabs.map((value) => ({ value, label: PANEL_TAB_LABEL[value] }))} tab={tab} onTab={(next) => openPanel(id, next)} />
      </div>
      <div {...tabPanel(ids, tab)} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {tab === 'comments' && comments ? (
          <CommentsPanel store={comments.store} canEdit={comments.canEdit} />
        ) : tab === 'history' ? (
          kind === 'page' ? (
            <HistoryPanel pageId={id} />
          ) : (
            <FileHistory id={id} shownId={shownId} />
          )
        ) : kind === 'page' ? (
          <PageFacts id={id} />
        ) : (
          <FileFacts id={id} shownId={shownId} />
        )}
      </div>
    </SidePanel>
  );
}
