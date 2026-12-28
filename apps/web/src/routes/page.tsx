import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import {
  usePageCaptureChanges,
  usePageChanges,
  usePageConnections,
  usePageSuggestions,
  useRefresh,
  useWorkspace,
} from '../lib/queries.js';
import { captureHighlightCss, suggestionMarkerCss } from '../lib/capture.js';
import { CaptureBanner } from '../components/capture/CaptureBanner.js';
import { SuggestionsPanel } from '../components/capture/SuggestionsPanel.js';
import {
  closeHistory,
  openHistory,
  pageWidthClass,
  useHistoryOpen,
  useHistoryTab,
  usePageWidth,
  useRefetchWhenChanged,
} from '../lib/pageUi.js';
import { usePageView } from '../lib/usePageView.js';
import { useLivePage } from '../lib/useLivePage.js';
import { loadSession } from '../lib/session.js';
import { blockHighlightCss, canCreatePages, visibleChanges } from '../lib/wiki.js';
import { AppTopBar } from '../components/AppTopBar.js';
import { Editor } from '../components/Editor.js';
import { OutdatedNote } from '../components/OutdatedNote.js';
import { HistoryDrawer } from '../components/HistoryDrawer.js';
import { LifecycleMenu } from '../components/LifecycleMenu.js';
import { PageHeader } from '../components/PageHeader.js';
import { PageStatus } from '../components/PageStatus.js';
import { PagePresence } from '../components/PagePresence.js';
import { PageConnections } from '../components/PageConnections.js';
import { CommentsPanel } from '../components/CommentsPanel.js';
import { FieldSetup } from '../components/fields/FieldSetup.js';
import { FieldsPanel } from '../components/fields/FieldsPanel.js';
import { usePageThreadStore, useThreads } from '../lib/useThreadStore.js';
import { blockSourcesOf } from '../lib/links.js';
import { ErrorNote, Loading } from '../components/ui.js';
import { Crumbs } from '../components/drive/Crumbs.js';
import { useDropSpot } from '../components/drive/DropLayer.js';
import { FolderContents } from '../components/drive/FolderContents.js';
import { NewMenu, useNewItems } from '../components/drive/NewMenu.js';
import { SearchHere } from '../components/drive/SearchHere.js';
import { useHasText } from '../lib/pageText.js';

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
  const { tenant, partnerSignIn } = useWorkspace();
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
  const historyOpen = useHistoryOpen(pageId);
  const historyTab = useHistoryTab(pageId);
  const width = usePageWidth();
  const livePage = useLivePage(pageId, reload);
  const { role: tenantRole } = useWorkspace();
  const threads = usePageThreadStore(pageId, {
    canEdit: livePage.access === 'write' && !archived,
    moderates: space?.myRole === 'admin' || tenantRole === 'owner' || tenantRole === 'admin',
  });
  const openThreads = [...useThreads(threads).values()].filter((t) => !t.resolved).length;
  const [showComments, setShowComments] = useState(commentsOpen === 1);
  useEffect(() => setShowComments(commentsOpen === 1), [pageId, commentsOpen]);
  useBlockFromHash(pageId);
  const selfId = loadSession()?.user.id ?? null;
  const authored = page?.latestVersion?.createdByType === 'user' && page.latestVersion.createdBy === selfId;
  const canReview =
    (space?.myRole === 'reviewer' || space?.myRole === 'admin') &&
    (space?.allowSelfApproval === true || !authored);

  // The drawer belongs to this page: leaving it closes the drawer.
  useEffect(() => () => closeHistory(), [pageId]);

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

  const [naming, setNaming] = useState(false);
  useEffect(() => setNaming(false), [pageId]);
  const written = useHasText(livePage.live?.ydoc ?? null, livePage.state === 'connected');
  const canAdd = page !== undefined && !archived && canCreatePages(space?.myRole ?? undefined);
  const target = canAdd ? { spaceId: page.spaceId, parentId: pageId, name: page.title } : null;
  const spot = useDropSpot(target, target ? `Add to ${target.name}` : `You can't add files to ${page?.title ?? 'this page'}`);
  const fresh = useNewItems(target, () => setNaming(true));

  if (!page || !controls) return isPending ? <Loading what="page" /> : <ErrorNote error={error} />;

  return (
    <div {...spot} className="min-h-[calc(100vh-6rem)]">
      {fresh.inputs}
      <AppTopBar
        crumbs={<Crumbs spaceId={page.spaceId} id={pageId} title={page.title} />}
        right={
          <>
            <PagePresence live={livePage.live} state={livePage.state} onReconnect={livePage.reconnect} />
            {controls.move && !archived && !partnerSignIn && (
              <Link
                to="/w/$tenantSlug/capture"
                params={{ tenantSlug: tenant.slug }}
                search={{ page: pageId }}
                className="rounded-md px-2 py-1 text-xs font-medium text-muted hover:bg-hover hover:text-fg max-md:hidden"
              >
                Capture here
              </Link>
            )}
            <span className="max-md:hidden">
              <SearchHere spaceId={page.spaceId} />
            </span>
            <NewMenu items={fresh.items} name={page.title} />
            <LifecycleMenu page={page} spaces={spaces} controls={controls} onChanged={changed} />
          </>
        }
      />
      {livePage.outdated && !archived && <OutdatedNote ydoc={livePage.live?.ydoc ?? null} unsaved={livePage.unsaved} />}
      <article className={`mx-auto flex w-full ${pageWidthClass(width)} flex-col gap-4 pt-4`}>
        {/* The changed blocks wear their author's colour here, as in the sidebar's list; in
            "changes from this capture" mode the capture's blocks wear the Routing engine's instead. */}
        <style>{captureId ? captureHighlightCss(captureChanges ?? []) : blockHighlightCss(entries ?? [])}</style>
        <style>{suggestionMarkerCss(openSuggestions)}</style>
        <PageHeader
          page={page}
          canEdit={controls.move}
          folder={written === false && page.collection === null}
          onRenamed={changed}
          meta={
            <div className="flex flex-wrap items-center gap-2">
              <PageStatus
                page={page}
                changedCount={visibleChanges(entries ?? []).length}
                controls={controls}
                canReview={canReview}
                tenantSlug={tenant.slug}
                onChanged={changed}
                onHistory={(tab) => openHistory(pageId, tab)}
              />
              {archived && <span className="rounded-full bg-hover px-2 py-0.5 text-xs text-muted">{page.archivedAt !== null ? 'In Trash' : 'Archived space'}</span>}
              <button
                type="button"
                aria-expanded={showComments}
                onClick={() => setShowComments((v) => !v)}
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
        {showComments && (
          <CommentsPanel store={threads} canEdit={livePage.access === 'write' && !archived} onClose={() => setShowComments(false)} />
        )}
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
        {historyOpen && (
          <HistoryDrawer
            pageId={pageId}
            canRestore={controls.restoreVersion}
            initialTab={historyTab ?? 'versions'}
            onClose={closeHistory}
            onRestored={changed}
          />
        )}
      </article>
    </div>
  );
}
