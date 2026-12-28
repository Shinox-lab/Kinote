import { useEffect, useMemo, useRef, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { CommentsExtension } from '@blocknote/core/comments';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import '../editor.css';
import { useResolvedTheme } from '../lib/useResolvedTheme.js';
import { loadSession } from '../lib/session.js';
import type { Live } from '../lib/useLivePage.js';
import { authorColor } from '../lib/wiki.js';
import type { ApiThreadStore } from '../lib/threadStore.js';
import { useThreads } from '../lib/useThreadStore.js';
import { usePeek } from '../lib/usePeek.js';
import { Button, ErrorNote, Loading } from './ui.js';
import { blockSourcesExtension, setBlockSources, type BlockSource } from './editor/blockSources.js';
import { linkTriggerExtension } from './editor/linkTrigger.js';
import { editorLinkOf, openEditorLink } from './editor/externalLinks.js';
import { commentRange } from './editor/commentRange.js';
import { useDropSpot } from './drive/DropLayer.js';
import { WIDTH_STEP, clampWidth, pastedText } from '../lib/picture.js';
import { namePasted, readDrop } from '../lib/pickFolder.js';
import { useUploads } from '../lib/useUploads.js';
import { dropTarget, filesOf, insertFiles } from './editor/filePaste.js';
import { widthOf } from './editor/PictureView.js';
import { WikiMenus, type EditorPlace } from './editor/menus.js';
import { EditorPlaceContext } from './editor/place.js';
import { wikiSchema } from './editor/schema.js';
import { copyDrawing } from './drawing/binding.js';
import { LiveDocContext, duplicateDrawingIds } from './drawing/drawingRules.js';

export type { BlockSource, EditorPlace };

/** A store with no threads, for an editor without comments (hooks can't be skipped). */
const NO_THREADS = { subscribe: () => () => undefined, getThreads: () => EMPTY_THREADS } as unknown as ApiThreadStore;
const EMPTY_THREADS = new Map();

/** The Y.XmlFragment that holds a page's blocks (BLOCK_FRAGMENT in apps/collab/src/fragment.ts). */
const BLOCK_FRAGMENT = 'document-store';

/** The BlockNote editor bound to the page's Yjs document. Mounted only once the provider exists. */
function BoundEditor({
  live,
  editable,
  place,
  sources,
  threads,
}: {
  live: Live;
  editable: boolean;
  place: EditorPlace;
  sources: BlockSource[];
  threads?: ApiThreadStore;
}) {
  const user = loadSession()?.user;
  const peek = usePeek();
  // The chips are made once per editor; they open whatever page the latest render says.
  const openRef = useRef(peek.open);
  openRef.current = peek.open;
  const editor = useCreateBlockNote(
    {
      schema: wikiSchema,
      // Replaces BlockNote's window.open(href, target), which leaves the opened
      // site a handle on this tab (externalLinks.ts).
      links: {
        onClick: (event) => {
          openEditorLink(editorLinkOf(event.target)?.getAttribute('href'));
          return true;
        },
      },
      collaboration: {
        // BlockNote only reads the awareness (cursors); the provider types it as nullable.
        provider: { awareness: live.provider.awareness ?? undefined },
        fragment: live.ydoc.getXmlFragment(BLOCK_FRAGMENT),
        user: { name: user?.name ?? 'Someone', color: authorColor(user?.id ?? '').accent },
      },
      extensions: [
        blockSourcesExtension((pageId) => openRef.current(pageId)),
        linkTriggerExtension(),
        ...(threads
          ? [
              CommentsExtension({
                threadStore: threads,
                resolveUsers: async (ids: string[]) =>
                  ids.map((id) => ({ id, username: threads.userName(id) ?? 'Someone', avatarUrl: '' })),
              }),
            ]
          : []),
      ],
    },
    [live, threads]
  );
  // A new thread remembers the block and the text it was started on.
  useEffect(() => {
    threads?.setWhere(() => ({
      blockId: editor.getTextCursorPosition().block.id,
      quote: editor.getSelectedText() || null,
    }));
  }, [editor, threads]);
  // From the panel: on the words selected, or the line the cursor is in.
  useEffect(() => {
    if (!threads || !editable) return;
    threads.start = () => {
      const { view, comments } = { view: editor.prosemirrorView, comments: editor.getExtension(CommentsExtension) };
      const range = commentRange(view.state);
      if (!range || !comments) return false;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, range.from, range.to)).scrollIntoView());
      comments.startPendingComment();
      return true;
    };
    return () => {
      threads.start = null;
    };
  }, [editor, threads, editable]);
  const sourceKey = sources.map((s) => `${s.blockId}:${s.pageId}:${s.title}`).join('|');
  useEffect(() => {
    setBlockSources(editor, sources);
    // `sources` is a new array on every render; its content is the trigger.
  }, [editor, sourceKey]);
  const theme = useResolvedTheme();
  const { add } = useUploads();
  const textSpot = useDropSpot('own', 'Show in text');
  const liveDoc = useMemo(() => ({ ydoc: live.ydoc, awareness: live.provider.awareness }), [live]);

  // A duplicated or pasted drawing block gets its own drawing (D12): two blocks never share a scene.
  useEffect(() => {
    if (!editable) return;
    return editor.onChange(() => {
      for (const { blockId, drawingId } of duplicateDrawingIds(editor.document as any)) {
        const block = editor.getBlock(blockId);
        if (block?.type !== 'drawing') continue;
        const fresh = crypto.randomUUID();
        copyDrawing(live.ydoc, drawingId, fresh);
        editor.updateBlock(block, { props: { drawingId: fresh } });
      }
    });
  }, [editor, editable, live]);

  // Pasted and dropped files are uploaded into the page's space, under the page.
  // The capture phase runs before BlockNote's own paste/drop handling, which
  // would otherwise consume a file paste without doing anything.
  const onPasteCapture = (e: ClipboardEvent) => {
    if (!editable) return;
    const files = filesOf(e.clipboardData);
    // Inside a drawing, Excalidraw decides (and refuses images with its own notice). Words copied with a picture of them are pasted as words.
    if (pastedText(e.clipboardData) !== 'files' || (e.target as HTMLElement).closest?.('input, textarea, .drawing-block')) return;
    e.preventDefault();
    e.stopPropagation();
    insertFiles(editor, namePasted(files, new Date()), { reference: editor.getTextCursorPosition().block.id, placement: 'after' }, place, add, true);
  };
  const onDropCapture = (e: DragEvent) => {
    if (!editable) return;
    const files = filesOf(e.dataTransfer);
    if (files.length === 0 || (e.target as HTMLElement).closest?.('input, textarea, .drawing-block')) return;
    // A folder cannot show in text: the page takes it in, as anywhere else on the screen.
    if (Array.from(e.dataTransfer.items).some((i) => i.webkitGetAsEntry?.()?.isDirectory)) {
      e.preventDefault();
      e.stopPropagation();
      void readDrop(e.dataTransfer).then((picked) => add(picked, { spaceId: place.spaceId, parentId: place.pageId, name: 'This page' }));
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const at = dropTarget(editor, { left: e.clientX, top: e.clientY }) ?? {
      reference: editor.getTextCursorPosition().block.id,
      placement: 'after' as const,
    };
    insertFiles(editor, files, at, place, add);
  };

  // The left and right arrows size a picture that is chosen; up and down leave it.
  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (!editable || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const { selection } = editor.prosemirrorView.state;
    if (e.target !== editor.domElement || !(selection instanceof NodeSelection) || selection.node.type.name !== 'fileEmbed') return;
    const { block } = editor.getTextCursorPosition();
    const figure = editor.domElement.querySelector<HTMLElement>(`[data-id="${block.id}"] [data-picture]`);
    if (block.type !== 'fileEmbed' || !figure) return;
    e.preventDefault();
    e.stopPropagation();
    const width = clampWidth((block.props.width || widthOf(figure)) + (e.key === 'ArrowRight' ? WIDTH_STEP : -WIDTH_STEP));
    if (width !== block.props.width) editor.updateBlock(block, { props: { width } });
    editor.setTextCursorPosition(block.id);
  };

  // A read-only editor leaves link clicks to the browser, which would follow the
  // link's stored target and rel (a collaborator can set rel="opener"). A plain
  // click opens it the same safe way as in an editable page.
  const onClickCapture = (e: ReactMouseEvent) => {
    if (editable || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = editorLinkOf(e.target);
    if (!link) return;
    e.preventDefault();
    openEditorLink(link.getAttribute('href'));
  };

  return (
    <div
      {...(editable ? textSpot : {})}
      onClickCapture={onClickCapture}
      onPasteCapture={onPasteCapture}
      onKeyDownCapture={onKeyDownCapture}
      onDropCapture={onDropCapture}
      onDragOverCapture={(e) => {
        if (editable && e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
    >
      <EditorPlaceContext.Provider value={place}>
        <LiveDocContext.Provider value={liveDoc}>
          <BlockNoteView editor={editor} editable={editable} theme={theme} slashMenu={false}>
            {editable && <WikiMenus editor={editor} place={place} />}
          </BlockNoteView>
        </LiveDocContext.Provider>
      </EditorPlaceContext.Provider>
    </div>
  );
}

/**
 * The live editor of one page, on the provider the page's shell opened (the
 * same one the presence reads). The editor is read-only when the token says
 * read or the page is archived; a failed token shows Try again. Connection
 * state and Reconnect live in the top bar's presence, not here.
 */
export function Editor({
  live,
  access,
  archived,
  error,
  retry,
  place,
  sources = [],
  threads,
  short = false,
}: {
  place: EditorPlace;
  /** A folder or a table with nothing written above it: what is below stays close. */
  short?: boolean;
  /** The page's comment store: comment marks and floating threads; none for no comments. */
  threads?: ApiThreadStore;
  /** Blocks the routing engine changed from a document page, shown with a "From:" chip. */
  sources?: BlockSource[];
  live: Live | null;
  access: 'read' | 'write';
  archived: boolean;
  error: unknown;
  retry: () => void;
}) {
  if (error) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ErrorNote error={error} />
        <Button variant="secondary" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }

  const editable = access === 'write' && !archived;
  // The editor waits for the first thread answer: BlockNote marks every comment it doesn't know as orphaned.
  useThreads(threads ?? NO_THREADS);
  const threadsReady = !threads || threads.loaded;
  return (
    <div className="flex flex-col gap-2">
      {!editable && live && <span className="w-fit rounded-full bg-hover px-2 py-0.5 text-xs text-fg">Read only</span>}
      {/* BlockNote indents its blocks to leave room for the side handles. Where the column has margin to spare
          (a screen wide enough for the sidebar and the page plus the indent) the indent hangs in the margin,
          so the text lines up with the title; narrower, it stays inside and nothing scrolls sideways. */}
      <div className={`${short ? '' : 'min-h-[16rem]'} min-[1100px]:-mx-[54px]`}>
        {live && threadsReady ? (
          <BoundEditor live={live} editable={editable} place={place} sources={sources} threads={threads} />
        ) : (
          <Loading what="editor" />
        )}
      </div>
    </div>
  );
}
