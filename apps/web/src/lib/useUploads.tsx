import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import type { ContentsItem } from '@kinote/contracts';
import { FolderPicker, type Place } from '../components/drive/FolderPicker.js';
import { NameClashDialog } from '../components/drive/NameClashDialog.js';
import { ApiError, NETWORK_ERROR, api, errorMessage } from './api.js';
import { newId } from './newId.js';
import { useRefresh, useWorkspace } from './queries.js';
import { WaitError, sendFile } from './sendFile.js';
import { readInput } from './pickFolder.js';
import { planUpload, sizeRefusal, type Clash, type ClashChoice, type Picked } from './uploadPlan.js';
import { LOST_WAITS_MS, isActive, reduceUploads, toStart, type UploadItem } from './uploadQueue.js';

/** Where files go: the top of a space, or a page in it. */
export interface UploadTarget {
  spaceId: string;
  parentId: string | null;
  /** The folder's or the space's name. */
  name: string;
}
/** What became of one file: stored (or found to be here), failed for now, or left out. */
export type UploadResult = { documentId: string; title: string } | { error: string } | null;

interface AddOptions {
  /** Pasted pictures all have one name, which nobody chose: keep every one, without a question. */
  keepAll?: boolean;
  /** Told about each file by its place in what was added; again when a failed one is retried. */
  onResult?: (index: number, result: UploadResult) => void;
}
interface Uploads {
  /** Queues files, after asking what must be asked. `target` null asks where to put them. False when the person thinks better of it. */
  add: (files: Picked | readonly File[], target: UploadTarget | null, o?: AddOptions) => Promise<boolean>;
  /** Sends a file as the next version of one that is here. */
  replace: (file: { id: string; title: string }, chosen: File, target: UploadTarget) => void;
  retry: (id: string) => void;
  /** Cancels one that is under way, or dismisses one that is over. */
  remove: (id: string) => void;
  cancelAll: () => void;
  clearFinished: () => void;
}

const ActionsContext = createContext<Uploads | null>(null);
const StateContext = createContext<{ uploads: readonly UploadItem[]; waiting: boolean }>({ uploads: [], waiting: false });

export function useUploads(): Uploads {
  const value = useContext(ActionsContext);
  if (!value) throw new Error('useUploads outside UploadsProvider');
  return value;
}
/** The queue itself, which changes many times a second while files go up. `waiting`: the server asked for a pause. */
export const useUploadState = () => useContext(StateContext);

/** A folder of a drop that is made when the first file for it is sent. */
interface Folder {
  name: string;
  parent: Folder | null;
  ref: string;
  id: string | null;
  making: Promise<string> | null;
}
/** What the reducer's plain data leaves out. */
interface Job {
  file: File | null;
  name: string;
  target: UploadTarget;
  folder: Folder | null;
  /** Kept through retries, so a file whose answer was lost is not stored twice. */
  ref: string;
  replaces: string | null;
  tell: (result: UploadResult) => void;
  stop: AbortController;
}

async function sha256(file: File): Promise<string | null> {
  if (!crypto.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The id of a folder, made first if need be, its parents before it. Several files ask at once; it is made once. */
function folderId(f: Folder, target: UploadTarget): Promise<string> {
  if (f.id !== null) return Promise.resolve(f.id);
  f.making ??= (async () => {
    try {
      const parent = f.parent ? await folderId(f.parent, target) : target.parentId;
      f.id = (await api.createFolder({ space_id: target.spaceId, parent_id: parent, name: f.name.slice(0, 200), client_ref: f.ref })).id;
      return f.id;
    } finally {
      f.making = null;
    }
  })();
  return f.making;
}

/**
 * The workspace's upload queue. It lives above the router outlet, so moving around the console does not stop it; it is
 * keyed by workspace, so a switch starts clean.
 */
export function UploadsProvider({ children }: { children: ReactNode }) {
  const { maxUploadBytes } = useWorkspace();
  const [uploads, dispatch] = useReducer(reduceUploads, []);
  const jobs = useRef(new Map<string, Job>());
  const sending = useRef(new Set<string>());
  const [pausedUntil, setPausedUntil] = useState(0);
  const [question, setQuestion] = useState<{ clashes: Clash[]; answer: (a: ClashChoice[] | null) => void } | null>(null);
  const [asking, setAsking] = useState<{ files: number; answer: (p: Place | null) => void } | null>(null);
  const refresh = useRefresh();
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const latest = useRef(uploads);
  latest.current = uploads;

  // Many files finish close together: the lists are asked for again once for all of them.
  const refreshing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSoon = useCallback(() => {
    refreshing.current ??= setTimeout(() => {
      refreshing.current = null;
      for (const part of ['contents', 'tree', 'file', 'reviews', 'updates', 'recent']) void refreshRef.current(part);
    }, 400);
  }, []);

  const send = useCallback(
    async (id: string) => {
      const job = jobs.current.get(id);
      if (!job || sending.current.has(id)) return;
      sending.current.add(id);
      dispatch({ type: 'start', id });
      const pause = (ms: number) => setPausedUntil((until) => Math.max(until, Date.now() + ms));
      try {
        const parentId = job.folder ? await folderId(job.folder, job.target) : job.target.parentId;
        if (job.stop.signal.aborted) return;
        if (!job.file) {
          dispatch({ type: 'stored', id, documentId: parentId!, unchanged: false });
          jobs.current.delete(id);
          return;
        }
        const form = new FormData();
        if (!job.replaces) {
          form.set('space_id', job.target.spaceId);
          if (parentId) form.set('parent_id', parentId);
          form.set('client_ref', job.ref);
        }
        form.set('file', job.file, job.name);
        const out = await sendFile(job.replaces ? `/api/v1/files/${job.replaces}/versions` : '/api/v1/files', form, {
          signal: job.stop.signal,
          onProgress: (sent) => dispatch({ type: 'progress', id, sent }),
        });
        dispatch({ type: 'stored', id, documentId: out.document.id, unchanged: out.unchanged });
        job.tell({ documentId: out.document.id, title: out.document.title });
        jobs.current.delete(id);
      } catch (err) {
        if (job.stop.signal.aborted) return;
        if (err instanceof WaitError || (err instanceof ApiError && err.code === 'rate_limited')) {
          pause(err instanceof WaitError ? err.ms : 5_000);
          dispatch({ type: 'pushBack', id });
        } else if (err instanceof ApiError && err.code === NETWORK_ERROR) {
          const tries = latest.current.find((i) => i.id === id)?.tries ?? 0;
          if (tries < LOST_WAITS_MS.length) pause(LOST_WAITS_MS[tries]!);
          else job.tell({ error: errorMessage(err) });
          dispatch({ type: 'lost', id, message: errorMessage(err) });
        } else {
          dispatch({ type: 'fail', id, message: errorMessage(err) });
          job.tell({ error: errorMessage(err) });
        }
      } finally {
        sending.current.delete(id);
        refreshSoon();
      }
    },
    [refreshSoon]
  );

  useEffect(() => {
    const wait = pausedUntil - Date.now();
    if (wait > 0) {
      const timer = setTimeout(() => setPausedUntil(0), wait);
      return () => clearTimeout(timer);
    }
    for (const item of toStart(uploads)) void send(item.id);
  }, [uploads, pausedUntil, send]);

  const busy = uploads.some(isActive);
  useEffect(() => {
    if (!busy) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [busy]);
  // A switch to another workspace, or signing out: what is left is stopped.
  useEffect(() => {
    const all = jobs.current;
    return () => all.forEach((job) => job.stop.abort());
  }, []);

  const actions = useMemo<Uploads>(() => {
    const row = (target: UploadTarget, item: Partial<UploadItem> & Pick<UploadItem, 'name'>): UploadItem => ({
      id: newId(), kind: 'file', size: 0, sent: 0, place: target.name, status: 'waiting', documentId: null, message: null, tries: 0, canRetry: true, ...item,
    });
    /** The last batch, over by now, makes room for this one. */
    const put = (items: UploadItem[]) => {
      if (!latest.current.some(isActive)) dispatch({ type: 'clearFinished' });
      dispatch({ type: 'add', items });
    };
    const plan = async (picked: Picked, target: UploadTarget, o: AddOptions) => {
      const say = (item: Partial<UploadItem> & Pick<UploadItem, 'name'>) => row(target, item);
      let planned: Awaited<ReturnType<typeof planUpload>>;
      try {
        planned = await planUpload(picked, target.parentId, {
          maxBytes: maxUploadBytes,
          list: async (id) => {
            const { items } = await api.contents(target.spaceId, id);
            if (id !== target.parentId) return items;
            // Those still on their way there count as well.
            const coming = [...jobs.current.values()].filter((j) => j.file && !j.folder && !j.replaces && j.target.spaceId === target.spaceId && j.target.parentId === id);
            return [...items, ...coming.map((j) => ({ kind: 'file', title: j.name, contentHash: null, fromSource: true }) as ContentsItem)];
          },
          hash: sha256,
          ask: (clashes) => (o.keepAll ? Promise.resolve(clashes.map(() => 'keep' as const)) : new Promise((answer) => setQuestion({ clashes, answer }))),
        });
      } catch (err) {
        const name = picked.folders[0]?.[0] ?? picked.files[0]?.path[0] ?? `${picked.files.length} files`;
        dispatch({ type: 'add', items: [say({ name, status: 'failed', canRetry: false, message: err instanceof Error ? err.message : errorMessage(err) })] });
        picked.files.forEach((_, index) => o.onResult?.(index, null));
        return false;
      } finally {
        setQuestion(null);
      }
      if (!planned) {
        picked.files.forEach((_, index) => o.onResult?.(index, null));
        return false;
      }

      const folders = new Map<string, Folder>();
      const items: UploadItem[] = [];
      const queue = (item: UploadItem, job: Omit<Job, 'stop' | 'target' | 'ref'>) => {
        items.push(item);
        jobs.current.set(item.id, { ...job, target, ref: newId(), stop: new AbortController() });
      };
      const placeOf = (key: string | null) => [target.name, ...(key ? key.split('/') : [])].join(' › ');
      for (const f of planned.folders) {
        const folder: Folder = { name: f.name, parent: f.parent === null ? null : folders.get(f.parent)!, ref: newId(), id: f.id, making: null };
        folders.set(f.key, folder);
        if (f.empty && f.id === null) queue(say({ kind: 'folder', name: f.name, place: placeOf(f.parent) }), { file: null, name: f.name, folder, replaces: null, tell: () => undefined });
      }
      const left = new Set(picked.files.keys());
      for (const f of planned.files) {
        left.delete(f.index);
        const tell = (result: UploadResult) => o.onResult?.(f.index, result);
        const item = say({ name: f.name, size: f.file.size, place: placeOf(f.folder) });
        if (f.outcome.do === 'refuse') {
          items.push({ ...item, status: 'failed', canRetry: false, message: f.outcome.message });
          tell({ error: f.outcome.message });
        } else if (f.outcome.do === 'already') {
          items.push({ ...item, status: 'duplicate', documentId: f.outcome.id });
          tell({ documentId: f.outcome.id, title: f.name });
        } else {
          queue(item, { file: f.file, name: f.name, folder: f.folder === null ? null : folders.get(f.folder)!, replaces: f.outcome.do === 'replace' ? f.outcome.id : null, tell });
        }
      }
      for (const index of left) o.onResult?.(index, null);
      put(items);
      return items.length > 0;
    };

    // One drop is settled before the next is looked at, so two questions never meet.
    let line: Promise<unknown> = Promise.resolve();
    const inLine = <T,>(work: () => Promise<T>): Promise<T> => {
      const next = line.then(work);
      line = next.catch(() => undefined);
      return next;
    };
    const drop = (id: string) => {
      const job = jobs.current.get(id);
      jobs.current.delete(id);
      job?.stop.abort();
      job?.tell(null);
      dispatch({ type: 'remove', id });
    };
    return {
      add: (files, target, o = {}) =>
        inLine(async () => {
          const picked = 'files' in files ? files : readInput(files);
          const unread = 'unread' in picked ? (picked.unread ?? []) : [];
          const sayUnread = (at: UploadTarget) =>
            put(unread.map((name) => row(at, { name, status: 'failed', canRetry: false, message: 'The browser could not read it, so it was not sent.' })));
          if (picked.files.length + picked.folders.length === 0) {
            if (target && unread.length > 0) sayUnread(target);
            return false;
          }
          const place = target ?? (await new Promise<Place | null>((answer) => setAsking({ files: picked.files.length, answer })).finally(() => setAsking(null)));
          if (place) {
            if (unread.length > 0) sayUnread(place);
            return plan(picked, place, o);
          }
          picked.files.forEach((_, index) => o.onResult?.(index, null));
          return false;
        }),
      replace: (file, chosen, target) => {
        const item = row(target, { name: chosen.name, size: chosen.size });
        const refused = sizeRefusal(chosen, maxUploadBytes);
        if (refused) return put([{ ...item, status: 'failed', canRetry: false, message: refused }]);
        // The file keeps its name; its bytes and their name are the new version's.
        jobs.current.set(item.id, { file: chosen, name: chosen.name, folder: null, target, ref: newId(), replaces: file.id, tell: () => undefined, stop: new AbortController() });
        put([item]);
      },
      retry: (id) => {
        setPausedUntil(0);
        dispatch({ type: 'retry', id });
      },
      remove: drop,
      cancelAll: () => latest.current.filter(isActive).forEach((i) => drop(i.id)),
      clearFinished: () => dispatch({ type: 'clearFinished' }),
    };
  }, [maxUploadBytes]);

  const state = useMemo(() => ({ uploads, waiting: pausedUntil > 0 }), [uploads, pausedUntil]);
  return (
    <ActionsContext.Provider value={actions}>
      <StateContext.Provider value={state}>
        {children}
        {asking && (
          <FolderPicker
            title={asking.files === 1 ? 'Where should this file go?' : `Where should these ${asking.files} files go?`}
            action="Upload here"
            onPick={asking.answer}
            onClose={() => asking.answer(null)}
          />
        )}
        {question && <NameClashDialog clashes={question.clashes} onAnswer={question.answer} />}
      </StateContext.Provider>
    </ActionsContext.Provider>
  );
}
