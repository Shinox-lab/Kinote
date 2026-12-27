import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ContentsFailure, ContentsItem, ContentsResponse } from '@kinote/contracts';
import { FolderPicker } from '../components/drive/FolderPicker.js';
import { Button } from '../components/ui.js';
import { Dialog } from '../components/ui/Dialog.js';
import { useToast } from '../components/ui/toast.js';
import { api, apiUrl, errorMessage } from './api.js';
import { saveVersion } from './download.js';
import { deleteQuestion, movedMessage, moveNote, restoredMessage, trashedMessage } from './drive.js';
import { useRefresh, useSpaces, useWorkspace } from './queries.js';

/** What of a page or file the actions go by. */
export type ActionItem = Pick<ContentsItem, 'id' | 'kind' | 'title' | 'itemsInside' | 'versionId'>;
/** A folder or the top of a space. `folder` is the page's name, null at the top. */
export interface Here {
  spaceId: string;
  parentId: string | null;
  folder: string | null;
}
/** Which page or file, and where it is. */
type Doc = { id: string; spaceId: string; parentId: string | null };
interface Target {
  spaceId: string;
  parentId: string | null;
  name: string;
}

interface ContentsActions {
  /** Asks where to, then moves. `done` runs once something has moved. */
  askMove: (items: readonly ActionItem[], from: Here, done?: () => void) => void;
  move: (items: readonly { id: string; title: string }[], to: Target, done?: () => void) => Promise<void>;
  /** Puts them in Trash, asking first when more would go than what is seen, or pages show it. `done` runs once something has gone. */
  remove: (items: readonly ActionItem[], done?: () => void) => void;
  /** The same for one page or file of which only its place is known, from its own screen or the sidebar. */
  askMoveOne: (doc: Doc, done?: () => void) => Promise<void>;
  removeOne: (doc: Doc, done?: () => void) => Promise<void>;
  restore: (ids: readonly string[]) => Promise<void>;
  /** Takes back the last thing done, waiting for it to finish first (Ctrl+Z right after Delete). */
  undo: () => Promise<void>;
  rename: (item: Pick<ActionItem, 'id' | 'kind'>, title: string) => Promise<void>;
  download: (items: readonly ActionItem[]) => Promise<void>;
  copyLink: (item: Pick<ActionItem, 'id' | 'kind'>) => Promise<void>;
}

const Context = createContext<ContentsActions | null>(null);

export function useContentsActions(): ContentsActions {
  const value = useContext(Context);
  if (!value) throw new Error('useContentsActions outside ContentsActionsProvider');
  return value;
}

/** Ids one call takes. */
const AT_ONCE = 200;
async function inBatches<R extends { failed: ContentsFailure[] }, K extends string>(
  ids: readonly string[],
  done: K,
  call: (ids: string[]) => Promise<R & Record<K, unknown[]>>
): Promise<R & Record<K, unknown[]>> {
  let all = await call(ids.slice(0, AT_ONCE));
  for (let i = AT_ONCE; i < ids.length; i += AT_ONCE) {
    const next = await call(ids.slice(i, i + AT_ONCE));
    all = { ...all, [done]: [...all[done], ...next[done]], failed: [...all.failed, ...next.failed] };
  }
  return all;
}

const CHANGED = ['contents', 'tree', 'page', 'file', 'archived', 'trash', 'updates', 'reviews', 'recent', 'needs-place', 'used-on'];

/**
 * Moving, deleting, renaming and downloading pages and files, from wherever they are shown, with the questions and the
 * messages that go with it. It sits above the screens, so Undo still works after going somewhere else.
 */
export function ContentsActionsProvider({ children }: { children: ReactNode }) {
  const { tenant } = useWorkspace();
  const { data: spaces = [] } = useSpaces();
  const queryClient = useQueryClient();
  const refresh = useRefresh();
  const toast = useToast();
  const [moving, setMoving] = useState<{ items: readonly ActionItem[]; from: Here; done?: () => void } | null>(null);
  const [deleting, setDeleting] = useState<{ count: number; ask: { title: string; notes: string[] }; go: () => void } | null>(null);
  const latest = useRef({ refresh, spaces });
  latest.current = { refresh, spaces };

  const actions = useMemo<ContentsActions>(() => {
    const key = ['t', tenant.id, 'contents'];
    const changed = () => Promise.all(CHANGED.map((part) => latest.current.refresh(part)));
    /** Shows a change at once; the answer from the server takes its place, also when it was refused. */
    const show = async (change: (items: ContentsItem[]) => ContentsItem[]) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueriesData<ContentsResponse>({ queryKey: key }, (old) => (old ? { ...old, items: change(old.items) } : old));
    };
    let last: Promise<void> = Promise.resolve();
    const attempt = (work: () => Promise<void>) => (last = run(work));
    const run = async (work: () => Promise<void>) => {
      const before = queryClient.getQueriesData<ContentsResponse>({ queryKey: key });
      try {
        await work();
      } catch (err) {
        for (const [k, data] of before) queryClient.setQueryData(k, data);
        toast.show({ text: errorMessage(err), bad: true });
      } finally {
        void changed();
      }
    };
    const without = (ids: readonly string[]) => {
      const gone = new Set(ids);
      return (items: ContentsItem[]) => (items.some((i) => gone.has(i.id)) ? items.filter((i) => !gone.has(i.id)) : items);
    };

    const move: ContentsActions['move'] = (items, to, done) =>
      attempt(async () => {
        const ids = items.map((i) => i.id);
        await show(without(ids));
        const { moved, failed } = await inBatches(ids, 'moved', (some) => api.moveContents(some, to));
        const undo = moved.length > 0 && moved.every((m) => m.canUndo) ? () => void putBack(moved) : null;
        toast.show({ text: movedMessage(moved, failed, to.name), bad: failed.length > 0, ...(undo ? { action: { label: 'Undo', run: undo } } : {}) });
        if (moved.length > 0) done?.();
      });
    const putBack = (moved: Awaited<ReturnType<typeof api.moveContents>>['moved']) =>
      attempt(async () => {
        await show(without(moved.map((m) => m.id)));
        const places = new Map<string, { to: { spaceId: string; parentId: string | null }; ids: string[] }>();
        for (const m of moved) {
          const at = `${m.fromSpaceId}:${m.fromParentId}`;
          if (!places.has(at)) places.set(at, { to: { spaceId: m.fromSpaceId, parentId: m.fromParentId }, ids: [] });
          places.get(at)!.ids.push(m.id);
        }
        const failed: ContentsFailure[] = [];
        for (const { to, ids } of places.values()) failed.push(...(await inBatches(ids, 'moved', (some) => api.moveContents(some, to))).failed);
        toast.show({ text: failed.length > 0 ? movedMessage([], failed, '') : 'Moved back.', bad: failed.length > 0 });
      });
    const restore: ContentsActions['restore'] = (ids) =>
      attempt(async () => {
        const { restored, failed } = await inBatches(ids, 'restored', (some) => api.restoreContents(some));
        toast.show({ text: restoredMessage(restored, failed), bad: failed.length > 0 });
      });
    const trash = (items: readonly ActionItem[], done?: () => void) =>
      attempt(async () => {
        const ids = items.map((i) => i.id);
        await show(without(ids));
        const { trashed, failed } = await inBatches(ids, 'trashed', (some) => api.trashContents(some));
        toast.show({
          text: trashedMessage(trashed, failed),
          bad: failed.length > 0,
          ...(trashed.length > 0 ? { action: { label: 'Undo', run: () => void restore(trashed.map((t) => t.id)) } } : {}),
        });
        if (trashed.length > 0) done?.();
      });

    /** What is known of `doc` in the folder it is in, above all how much is inside it. */
    const find = async (doc: Doc): Promise<{ item: ContentsItem; from: Here } | null> => {
      try {
        const all = await queryClient.fetchQuery({ queryKey: [...key, doc.spaceId, doc.parentId], queryFn: () => api.contents(doc.spaceId, doc.parentId), staleTime: 5_000 });
        const item = all.items.find((i) => i.id === doc.id);
        if (item) return { item, from: { spaceId: doc.spaceId, parentId: doc.parentId, folder: all.path.at(-1)?.title ?? null } };
        toast.show({ text: 'It is no longer there. Someone may have moved or deleted it.', bad: true });
      } catch (err) {
        toast.show({ text: errorMessage(err), bad: true });
      }
      return null;
    };
    const remove: ContentsActions['remove'] = (items, done) => {
      last = (async () => {
        // Only a file, or a folder with files in it, can be shown on a page.
        const ids = items.filter((i) => i.kind === 'file' || i.itemsInside > 0).map((i) => i.id);
        // It can be undone, so not knowing where it is shown is no reason not to delete it.
        const used = ids.length > 0 && ids.length <= AT_ONCE ? await api.usedOn(ids).catch(() => null) : null;
        const ask = deleteQuestion(items, used);
        if (ask) setDeleting({ count: items.length, ask, go: () => void trash(items, done) });
        else await trash(items, done);
      })();
    };

    return {
      move,
      restore,
      undo: async () => {
        await last;
        toast.act();
      },
      askMove: (items, from, done) => setMoving({ items, from, done }),
      remove,
      askMoveOne: async (doc, done) => {
        const found = await find(doc);
        if (found) setMoving({ items: [found.item], from: found.from, done });
      },
      removeOne: async (doc, done) => {
        const found = await find(doc);
        if (found) remove([found.item], done);
      },
      rename: (item, title) =>
        attempt(async () => {
          await show((items) => (items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? { ...i, title } : i)) : items));
          await (item.kind === 'page' ? api.renamePage(item.id, title) : api.renameFile(item.id, title));
        }),
      download: async (items) => {
        try {
          const [one] = items;
          if (items.length === 1 && one!.kind === 'file' && one!.versionId) return await saveVersion(one!.versionId, one!.title);
          if (items.length > AT_ONCE) {
            toast.show({ text: `Up to ${AT_ONCE} things can be downloaded at once. Choose less, or download the folder they are in.`, bad: true });
            return;
          }
          window.location.assign(apiUrl((await api.zipLink(items.map((i) => i.id))).url));
        } catch (err) {
          toast.show({ text: errorMessage(err), bad: true });
        }
      },
      copyLink: async (item) => {
        const link = `${window.location.origin}/w/${tenant.slug}/${item.kind === 'page' ? 'p' : 'f'}/${item.id}`;
        try {
          await navigator.clipboard.writeText(link);
          toast.show({ text: 'Link copied.' });
        } catch {
          toast.show({ text: `The browser did not allow copying. The link is ${link}`, bad: true });
        }
      },
    };
  }, [tenant.id, tenant.slug, queryClient, toast]);

  const from = moving && spaces.find((s) => s.id === moving.from.spaceId);
  return (
    <Context.Provider value={actions}>
      {children}
      {moving && (
        <FolderPicker
          title={moving.items.length === 1 ? `Move “${moving.items[0]!.title}”` : `Move ${moving.items.length} items`}
          action="Move here"
          start={from && from.kind !== 'inbox' ? { spaceId: from.id, parentId: moving.from.parentId, name: moving.from.folder ?? from.name, within: moving.from.folder ? from.name : '' } : null}
          without={moving.items.map((i) => i.id)}
          same={moving.from}
          note={(place) => {
            const to = spaces.find((s) => s.id === place.spaceId);
            const notes = from && to ? moveNote(from, to) : [];
            return notes.length > 0 ? notes.map((n) => <p key={n}>{n}</p>) : null;
          }}
          onPick={(place) => {
            setMoving(null);
            void actions.move(moving.items, place, moving.done);
          }}
          onClose={() => setMoving(null)}
        />
      )}
      {deleting && (
        <Dialog
          title={deleting.ask.title}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setDeleting(null);
                  deleting.go();
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          {deleting.ask.notes.map((note) => (
            <p key={note} className="text-sm">
              {note}
            </p>
          ))}
          <p className="text-sm text-muted">You can restore {deleting.count === 1 ? 'it' : 'them'} from Trash.</p>
        </Dialog>
      )}
    </Context.Provider>
  );
}
