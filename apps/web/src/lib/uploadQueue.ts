// The console's upload queue as plain data. Three files go at a time; one that is refused, already there or failed never
// stops the others. A file the server has stored is finished: reading its text is the folder's news, not the upload's.

export type UploadStatus = 'waiting' | 'uploading' | 'done' | 'duplicate' | 'failed';

export interface UploadItem {
  id: string;
  /** An empty folder of a dropped folder is a line of its own; the others are made along with their files. */
  kind: 'file' | 'folder';
  name: string;
  size: number;
  /** Bytes the server has been sent. */
  sent: number;
  /** Where it goes, in words. */
  place: string;
  status: UploadStatus;
  /** The stored file, or the one it was found to be. */
  documentId: string | null;
  /** A plain sentence for a failed one. */
  message: string | null;
  /** How often the connection was lost on it. */
  tries: number;
  canRetry: boolean;
}

export type UploadAction =
  | { type: 'add'; items: UploadItem[] }
  | { type: 'start'; id: string }
  | { type: 'progress'; id: string; sent: number }
  | { type: 'stored'; id: string; documentId: string; unchanged: boolean }
  | { type: 'lost'; id: string; message: string }
  | { type: 'pushBack'; id: string }
  | { type: 'fail'; id: string; message: string }
  | { type: 'retry'; id: string }
  | { type: 'remove'; id: string }
  | { type: 'clearFinished' };

export const AT_ONCE = 3;
/** A lost connection is tried this often more, after these waits. */
export const LOST_WAITS_MS = [2_000, 6_000];

export function reduceUploads(state: UploadItem[], action: UploadAction): UploadItem[] {
  const patch = (id: string, change: (i: UploadItem) => Partial<UploadItem>) => state.map((i) => (i.id === id ? { ...i, ...change(i) } : i));
  switch (action.type) {
    case 'add':
      return [...state, ...action.items];
    case 'start':
      return patch(action.id, (i) => (i.status === 'waiting' ? { status: 'uploading', sent: 0 } : {}));
    case 'progress':
      return patch(action.id, (i) => (i.status === 'uploading' ? { sent: Math.min(i.size, action.sent) } : {}));
    case 'stored':
      return patch(action.id, () => ({ status: action.unchanged ? 'duplicate' : 'done', documentId: action.documentId, message: null }));
    case 'lost':
      return patch(action.id, (i) =>
        i.tries < LOST_WAITS_MS.length ? { status: 'waiting', tries: i.tries + 1, sent: 0 } : { status: 'failed', message: action.message, sent: 0 }
      );
    case 'pushBack':
      return patch(action.id, () => ({ status: 'waiting', sent: 0 }));
    case 'fail':
      return patch(action.id, () => ({ status: 'failed', message: action.message, sent: 0 }));
    case 'retry':
      return patch(action.id, (i) => (i.status === 'failed' && i.canRetry ? { status: 'waiting', tries: 0, message: null } : {}));
    case 'remove':
      return state.filter((i) => i.id !== action.id);
    case 'clearFinished':
      return state.filter((i) => i.status !== 'done' && i.status !== 'duplicate');
  }
}

export const isActive = (i: UploadItem) => i.status === 'waiting' || i.status === 'uploading';

/** The next ones to send, in the order they were added. */
export function toStart(state: readonly UploadItem[]): UploadItem[] {
  const free = AT_ONCE - state.filter((i) => i.status === 'uploading').length;
  return free <= 0 ? [] : state.filter((i) => i.status === 'waiting').slice(0, free);
}

/** The tray's one line. */
export function batchLine(state: readonly UploadItem[]): { active: boolean; text: string; percent: number } {
  const count = (status: UploadStatus) => state.filter((i) => i.status === status).length;
  const only = state.length === 1 ? state[0]! : null;
  if (state.some(isActive)) {
    const over = state.filter((i) => !isActive(i)).length;
    const total = state.reduce((n, i) => n + i.size, 0);
    const sent = state.reduce((n, i) => n + (isActive(i) ? i.sent : i.size), 0);
    const percent = total === 0 ? 0 : Math.min(99, Math.floor((sent / total) * 100));
    return { active: true, percent, text: `Uploading ${only ? only.name : `${over + 1} of ${state.length}`} · ${percent}%` };
  }
  const [done, same, failed] = [count('done'), count('duplicate'), count('failed')];
  const text = only
    ? `${only.name} ${done ? 'uploaded' : same ? 'is already here' : 'was not uploaded'}`
    : [done && `${done} uploaded`, same && `${same} already here`, failed && `${failed} not uploaded`].filter(Boolean).join(', ');
  return { active: false, percent: 100, text };
}

/** What a row says about its file. */
export function statusLine(i: UploadItem): string {
  switch (i.status) {
    case 'waiting':
      return i.tries > 0 ? 'Connection lost. Trying again…' : 'Waiting';
    case 'uploading':
      if (i.kind === 'folder') return 'Making the folder';
      return i.size > 0 && i.sent >= i.size ? 'Saving' : `${Math.floor((i.sent / Math.max(1, i.size)) * 100)}%`;
    case 'done':
      return i.place;
    case 'duplicate':
      return 'Already here';
    case 'failed':
      return i.message ?? 'Something went wrong. Please try again.';
  }
}
