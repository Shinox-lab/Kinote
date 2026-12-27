import { useEffect, useRef, useState } from 'react';
import { useParams, useSearch } from '@tanstack/react-router';
import {
  usePageCaptureChanges,
  usePageChanges,
  usePageConnections,
  usePageSuggestions,
  useRefresh,
  useSpaceTree,
  useWorkspace,
} from '../lib/queries.js';
import { captureHighlightCss, suggestionMarkerCss } from '../lib/capture.js';
import { CaptureBanner } from '../components/capture/CaptureBanner.js';
import { SuggestionsPanel } from '../components/capture/SuggestionsPanel.js';
import { closePanel, openPanel, togglePanel, usePanel } from '../lib/panel.js';
import { pageWidthClass, usePageWidth, useRefetchWhenChanged } from '../lib/pageUi.js';
import { usePageView } from '../lib/usePageView.js';
import { useLivePage } from '../lib/useLivePage.js';
import { NOT_SENT, liveState, pageState, stateText, wouldLose } from '../lib/states.js';
import { useUnsaved } from '../lib/useUnsaved.js';
import { useSaving } from '../lib/useSaving.js';
import { blockHighlightCss, canCreatePages, mayReview, visibleChanges } from '../lib/wiki.js';
import { AppTopBar } from '../components/AppTopBar.js';
import { Editor } from '../components/Editor.js';
import { OutdatedNote } from '../components/OutdatedNote.js';
import { ItemPanel } from '../components/ItemPanel.js';
import { LifecycleMenu } from '../components/LifecycleMenu.js';
import { PageHeader } from '../components/PageHeader.js';
import { PageStatus } from '../components/PageStatus.js';
import { PagePresence } from '../components/PagePresence.js';
import { PageConnections } from '../components/PageConnections.js';
import { FieldSetup } from '../components/fields/FieldSetup.js';
import { FieldsPanel } from '../components/fields/FieldsPanel.js';
import { usePageThreadStore, useThreads } from '../lib/useThreadStore.js';
import { blockSourcesOf } from '../lib/links.js';
import { DidNotOpen } from '../components/NotHere.js';
import { ErrorNote, Loading } from '../components/ui.js';
import { Crumbs, WayUp } from '../components/drive/Crumbs.js';
import { useDropSpot } from '../components/drive/DropLayer.js';
import { FolderContents } from '../components/drive/FolderContents.js';
import { NewMenu, useNewItems } from '../components/drive/NewMenu.js';
import { useHasText } from '../lib/pageText.js';
import { useInView } from '../lib/useInView.js';

/** A `#block-<id>` address (a mention notification) scrolls to that block once the editor shows it. */
function useBlockFromHash(pageId: string) {
  useEffect(() => {
    const match = /^#block-(.+)$/.exec(window.location.hash);
    if (!match) return;
    const blockId = decodeURIComponent(match[1]!);
    let tries = 0;
    const timer = setInterval(() => {
      const el = document.querySelector<HTMLElement>(`[data-node-type="blockContainer"][data-id="${CSS.escape(blockId)}"]`);
      if (el || ++tries > 50) clearInterval(timer);
      el?.scrollIntoView({ block: 'center' });
    }, 100);
    return () => clearInterval(timer);
  }, [pageId]);
}

/** `/w/$tenantSlug/p/$pageId`: a quiet page: where it is, its status, its title, and the live editor. */
export function PagePage() {
  const { tenant } = useWorkspace();
  const { pageId } = useParams({ from: '/w/$tenantSlug/p/$pageId' });
  const refresh = useRefresh();
  const { page, error, isPending, spaces, space, archived, controls, reload, changed } = usePageView(pageId);
  const { data: entries } = usePageChanges(pageId);
  useRefetchWhenChanged(entries ? visibleChanges(entries).length : undefined, reload);
  const { capture: captureId, comments: commentsOpen } = useSearch({ from: '/w/$tenantSlug/p/$pageId' });
  const { data: captureChanges } = usePageCaptureChanges(pageId, captureId);
  const { data: suggestions } = usePageSuggestions(pageId);
  const { data: connections } = usePageConnections(pageId);
  const openSuggestions = (suggestions ?? []).filter((s) => s.status === 'open');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const panel = usePanel(pageId);
  const width = usePageWidth();
  const livePage = useLivePage(pageId, reload);
  const { role: tenantRole } = useWorkspace();
  const threads = usePageThreadStore(pageId, {
    canEdit: livePage.access === 'write' && !archived,
    moderates: space?.myRole === 'admin' || tenantRole === 'owner' || tenantRole === 'admin',
  });
  const openThreads = [...useThreads(threads).values()].filter((t) => !t.resolved).length;
  useEffect(() => {
    if (commentsOpen === 1) openPanel(pageId, 'comments');
    return closePanel;
  }, [pageId, commentsOpen]);
  useBlockFromHash(pageId);
  const canReview = mayReview(space, page?.latestVersion ?? null);
  const typing = useSaving(pageId, livePage.unsaved, () => refresh('page', pageId));
  // The bar says how the page stands while the line under the title is out of sight.
  const [line, setLine] = useState<HTMLSpanElement | null>(null);
  const lineInView = useInView(line);

  // The badge moved (indexing finished, a review landed): what changed since the indexed version moved with it.
  const badge = page?.badge;
  const lastBadge = useRef(badge);
  useEffect(() => {
    if (badge !== undefined && lastBadge.current !== undefined && lastBadge.current !== badge) {
      void refresh('page', pageId, 'changes');
    }
    lastBadge.current = badge;
    // `refresh` is a new function every render; the badge is the trigger.
  }, [badge, pageId]);

  const { question: leaving } = useUnsaved(wouldLose({ access: livePage.access, connection: livePage.state, unsaved: livePage.unsaved }), NOT_SENT, (from, to) => from.pathname === to.pathname);

  const [naming, setNaming] = useState(false);
  useEffect(() => setNaming(false), [pageId]);
  const written = useHasText(livePage.live?.ydoc ?? null, livePage.state === 'connected');
  // A folder with something in it is as wide as a space; a new page is a page to write on. What it was when it opened
  // stays, so nothing moves under someone writing its first words.
  const { data: tree } = useSpaceTree(page?.spaceId);
  const inTree = tree?.nodes.find((n) => n.id === pageId);
  const opened = useRef<{ id: string; folder: boolean } | null>(null);
  if (page && inTree && opened.current?.id !== pageId) {
    opened.current = { id: pageId, folder: !inTree.hasText && page.collection === null && tree!.nodes.some((n) => n.parentId === pageId) };
  }
  const folder = opened.current?.id === pageId && opened.current.folder;
  const canAdd = page !== undefined && !archived && canCreatePages(space?.myRole ?? undefined);
  const target = canAdd ? { spaceId: page.spaceId, parentId: pageId, name: page.title } : null;
  const spot = useDropSpot(target, target ? `Add to ${target.name}` : `You can't add files to ${page?.title ?? 'this page'}`);
  const fresh = useNewItems(target, () => setNaming(true));

  if (!page || !controls) return isPending ? <Loading what="page" /> : <DidNotOpen what="page" error={error} />;

  const reviewRequired = space?.reviewRequired ?? false;
  const asked = pageState(page, { reviewRequired, canEdit: canCreatePages(space?.myRole) });
  // What it said before the last letters is not repeated: "Approved" is no longer true of them.
  const standing = typing.behind && reviewRequired && asked && !asked.next ? { word: 'Saved', tone: 'fine' as const } : asked;
  const state = archived ? standing : liveState(standing, { access: livePage.access, connection: livePage.state, unsaved: livePage.unsaved || typing.saving });

  return (
    <div {...spot} className="min-h-[calc(100vh-6rem)]">
      {fresh.inputs}
      <AppTopBar
        title={page.title}
        crumbs={<Crumbs spaceId={page.spaceId} id={pageId} title={page.title} />}
        right={
          <>
            <PagePresence live={livePage.live} state={livePage.state} word={state && !lineInView ? stateText({ ...state, note: undefined }) : undefined} onReconnect={livePage.reconnect} />
            <NewMenu items={fresh.items} name={page.title} />
            <LifecycleMenu
              page={page}
              spaces={spaces}
              controls={controls}
              acts={{ details: () => openPanel(pageId, 'details'), comments: () => openPanel(pageId, 'comments'), history: () => openPanel(pageId, 'history') }}
              onChanged={changed}
            />
          </>
        }
      />
      {!archived && <OutdatedNote ydoc={livePage.live?.ydoc ?? null} outdated={livePage.outdated} unsaved={livePage.access === 'read' && livePage.unsaved} />}
      {leaving}
      <article className={`flex flex-col gap-4 pt-4 max-md:pt-1 ${pageWidthClass(folder ? 'full' : width)}`}>
        {/* While the list of changes is open the changed blocks wear their author's colour here too; in
            "changes from this capture" mode the capture's blocks wear the Routing engine's instead. */}
        <style>{captureId ? captureHighlightCss(captureChanges ?? []) : panel?.tab === 'history' && panel.changes ? blockHighlightCss(entries ?? []) : ''}</style>
        <style>{suggestionMarkerCss(openSuggestions)}</style>
        <WayUp spaceId={page.spaceId} parentId={page.parentId} />
        <PageHeader
          page={page}
          canEdit={controls.move}
          folder={written === false && page.collection === null}
          onRenamed={changed}
          meta={
            <div className="flex flex-wrap items-center gap-2">
              <PageStatus
                ref={setLine}
                page={page}
                state={state}
                controls={controls}
                canReview={canReview}
                tenantSlug={tenant.slug}
                onChanged={changed}
              />
              {archived && <span className="rounded-full bg-hover px-2 py-0.5 text-xs text-muted">{page.archivedAt !== null ? 'In Trash' : 'Archived space'}</span>}
              <button
                type="button"
                aria-expanded={panel?.tab === 'comments'}
                onClick={() => togglePanel(pageId, 'comments')}
                className="rounded-full px-2 py-0.5 text-xs font-medium text-muted hover:bg-hover hover:text-fg max-md:min-h-11"
              >
                {openThreads > 0 ? `${openThreads} ${openThreads === 1 ? 'comment' : 'comments'}` : 'Comments'}
              </button>
              {openSuggestions.length > 0 && (
                <button
                  type="button"
                  aria-expanded={showSuggestions}
                  onClick={() => setShowSuggestions((v) => !v)}
                  className="rounded-full border border-dashed border-[var(--routing)] bg-[var(--routing-tint)] px-2 py-0.5 text-xs font-medium text-fg max-md:min-h-11"
                >
                  {openSuggestions.length} {openSuggestions.length === 1 ? 'suggestion' : 'suggestions'}
                </button>
              )}
            </div>
          }
        />
        {page.rowOf && (
          <FieldsPanel
            pageId={pageId}
            ydoc={livePage.live?.ydoc ?? null}
            collection={page.rowOf}
            canEdit={livePage.access === 'write' && !archived}
            canEditFields={controls.move && !archived}
          />
        )}
        {page.collection && <FieldSetup collection={page.collection} canEdit={controls.move && !archived} onChanged={changed} />}
        {captureId && <CaptureBanner pageId={pageId} captureId={captureId} changes={captureChanges ?? []} />}
        {showSuggestions && openSuggestions.length > 0 && <SuggestionsPanel pageId={pageId} suggestions={openSuggestions} />}
        {/* A failed refetch keeps the last page on screen and says so. */}
        <ErrorNote error={error} />
        <Editor
          key={pageId}
          live={livePage.live}
          access={livePage.access}
          archived={archived}
          error={livePage.error}
          retry={livePage.retry}
          place={{ pageId, spaceId: page.spaceId }}
          sources={connections ? blockSourcesOf(connections) : []}
          threads={threads}
          short={written === false || page.collection !== null}
        />
        {space && !archived && (
          <FolderContents
            key={`contents-${pageId}`}
            space={space}
            parentId={pageId}
            folder={page.title}
            hasText={written !== false}
            isCollection={page.collection !== null}
            canEdit={canAdd}
            newItems={fresh.items}
            naming={naming}
            onNaming={setNaming}
          />
        )}
        <PageConnections pageId={pageId} />
      </article>
      <ItemPanel id={pageId} kind="page" title={page.title} comments={{ store: threads, canEdit: livePage.access === 'write' && !archived }} />
    </div>
  );
}
