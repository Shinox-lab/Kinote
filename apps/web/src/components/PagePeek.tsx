import { useEffect, useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { blockSourcesOf } from '../lib/links.js';
import { usePageConnections, useWorkspace } from '../lib/queries.js';
import { openPanel } from '../lib/panel.js';
import { useLivePage } from '../lib/useLivePage.js';
import { usePageView } from '../lib/usePageView.js';
import { usePeek } from '../lib/usePeek.js';
import { NOT_SENT, liveState, wouldLose } from '../lib/states.js';
import { usePageThreadStore } from '../lib/useThreadStore.js';
import { useUnsaved } from '../lib/useUnsaved.js';
import { Editor } from './Editor.js';
import { ItemPanel } from './ItemPanel.js';
import { ConnectionsList } from './PageConnections.js';
import { Crumbs } from './drive/Crumbs.js';
import { CloseIcon } from './icons.js';
import { LifecycleMenu } from './LifecycleMenu.js';
import { NotOpened } from './NotHere.js';
import { OutdatedNote } from './OutdatedNote.js';
import { StateLine } from './State.js';
import { Loading } from './ui.js';

/**
 * A page beside the current screen (`?peek=`): its title, the live editor
 * (editable when the reader may edit) and its connections. Escape or Close
 * shuts it; "Open as full page" goes to the page itself.
 */
export function PagePeek({ pageId }: { pageId: string }) {
  const { tenant, role: tenantRole } = useWorkspace();
  const peek = usePeek();
  const { page, error, isPending, space, spaces, archived, controls, reload, changed } = usePageView(pageId);
  const livePage = useLivePage(pageId, reload);
  const { data: connections } = usePageConnections(pageId);
  const threads = usePageThreadStore(pageId, {
    canEdit: livePage.access === 'write' && !archived,
    moderates: space?.myRole === 'admin' || tenantRole === 'owner' || tenantRole === 'admin',
  });
  const here = { access: livePage.access, connection: livePage.state, unsaved: livePage.unsaved };
  const { question: leaving } = useUnsaved(wouldLose(here), NOT_SENT, (from, to) => from.pathname === to.pathname && (to.search as { peek?: string }).peek === pageId);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) peek.close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => panelRef.current?.focus(), [pageId]);

  return (
    <>
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label="Page preview"
      className="fixed inset-y-0 right-(--panel-room) z-30 flex w-[45vw] min-w-[420px] max-w-[760px] flex-col border-l border-line bg-page shadow-pop outline-none max-md:inset-0 max-md:w-full max-md:min-w-0 max-md:max-w-none"
    >
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
        <div className="min-w-0">{page && <Crumbs spaceId={page.spaceId} id={pageId} title={page.title} />}</div>
        <div className="flex shrink-0 items-center gap-1">
          <Link
            to="/w/$tenantSlug/p/$pageId"
            params={{ tenantSlug: tenant.slug, pageId }}
            search={{}}
            className="rounded-md px-2 py-1 text-xs font-medium text-muted hover:bg-hover hover:text-fg max-md:min-h-11"
          >
            Open as full page
          </Link>
          {page && controls && <LifecycleMenu page={page} spaces={spaces} controls={controls} acts={{ details: () => openPanel(pageId, 'details'), comments: () => openPanel(pageId, 'comments'), history: () => openPanel(pageId, 'history') }} onGone={peek.close} onChanged={changed} />}
          <button
            type="button"
            aria-label="Close"
            title="Close (Esc)"
            onClick={peek.close}
            className="flex size-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg max-md:size-11"
          >
            <CloseIcon />
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {!page ? (
          isPending ? (
            <Loading what="page" />
          ) : (
            <NotOpened what="page" error={error} />
          )
        ) : (
          <div className="flex flex-col gap-4">
            <h1 className="text-2xl font-semibold tracking-tight text-fg">
              {page.icon && <span aria-hidden="true">{page.icon} </span>}
              {page.title}
            </h1>
            {!archived && <StateLine state={liveState(null, here)} label="Page status" />}
            {!archived && <OutdatedNote ydoc={livePage.live?.ydoc ?? null} outdated={livePage.outdated} unsaved={livePage.access === 'read' && livePage.unsaved} />}
            {leaving}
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
            />
            {connections && <ConnectionsList connections={connections} />}
          </div>
        )}
      </div>
    </aside>
    {page && <ItemPanel id={pageId} kind="page" title={page.title} comments={{ store: threads, canEdit: livePage.access === 'write' && !archived }} />}
    </>
  );
}
