import type { FileDetails, SpaceRole } from '@kinote/contracts';

// What the file screen offers each role. The server enforces every rule again;
// this only keeps people from being offered what would be refused.

const RANK: Record<SpaceRole, number> = { viewer: 0, editor: 1, reviewer: 2, admin: 3 };
const rankOf = (role: SpaceRole | null): number => (role === null ? -1 : RANK[role]);

export interface FileControlsInput {
  role: SpaceRole | null;
  spaceArchived: boolean;
  archived: boolean;
  /** The file is in the Inbox, where its creator may restore it. */
  inbox: boolean;
  placement: FileDetails['placement'];
  /** The file's source has removed it (`sourceDeletedAt` is set). */
  sourceDeleted: boolean;
  badge: string;
}

export interface FileControls {
  replace: boolean;
  move: boolean;
  withdraw: boolean;
  archive: boolean;
  restore: boolean;
  retry: boolean;
  /** A withdrawn file can go back into search (or to review). */
  indexAgain: boolean;
  dismissRemoval: boolean;
  download: boolean;
  chunks: boolean;
  /** A source keeps this file in sync: say so instead of offering Replace. */
  managedBy: boolean;
}

const READ_FAILED = /^Extraction failed$| could not be read$/;
const INDEX_FAILED = /^Index failed$| failed to index$/;

export function fileControls({ role, spaceArchived, archived, placement, sourceDeleted, badge }: FileControlsInput): FileControls {
  const rank = rankOf(role);
  const live = !archived && !spaceArchived;
  const editor = live && rank >= RANK.editor;
  return {
    replace: editor && placement !== 'synced',
    move: editor,
    withdraw: live && rank >= RANK.reviewer,
    archive: live && rank >= RANK.editor,
    restore: archived && !spaceArchived && rank >= RANK.editor,
    retry: editor && (READ_FAILED.test(badge) || INDEX_FAILED.test(badge)),
    indexAgain: editor && badge === 'Withdrawn' && !sourceDeleted,
    dismissRemoval: editor && placement === 'synced' && sourceDeleted,
    download: true,
    chunks: rank >= RANK.editor,
    managedBy: placement === 'synced',
  };
}

/** The version the screen opens on: editors the latest, everyone else only the published one. */
export function publishedVersionId(details: Pick<FileDetails, 'latestVersion' | 'publishedVersion'>, role: SpaceRole | null): string | null {
  return rankOf(role) >= RANK.editor ? (details.latestVersion?.id ?? null) : (details.publishedVersion?.id ?? null);
}

/** A name safe to hand to the browser's save dialog: no path separators, no control characters. */
export function downloadFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[/\\]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned === '' ? 'file' : cleaned;
}

/** A size for people: bytes up to 1 KB, then one decimal of KB, MB or GB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString('en-US')} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`;
}
