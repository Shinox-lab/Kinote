import type { ContentsItem } from '@kinote/contracts';
import { formatBytes } from './fileUi.js';

// What a drop turns into: which folders to make, what each file is called, and what to ask the person first. Nothing is
// sent before this is settled.

/** A file, and the names of the folders it was in. */
export interface PickedFile {
  file: File;
  path: string[];
}
export interface Picked {
  files: PickedFile[];
  /** Folders as paths of names: at least the empty ones, which no file names. */
  folders: string[][];
  /** What the browser could not read, by name; left out when it could read everything. */
  unread?: string[];
}
export interface PlannedFolder {
  /** Its path as dropped, joined by `/`. */
  key: string;
  name: string;
  /** The key of the folder it goes in; null for the place of the drop. */
  parent: string | null;
  /** The folder in Kinote this adds to; null for one to make. */
  id: string | null;
  /** Nothing goes into it, so nothing else would make it. */
  empty: boolean;
}
export interface PlannedFile {
  /** Its place in the drop. */
  index: number;
  file: File;
  name: string;
  /** The key of the folder it goes in; null for the place of the drop. */
  folder: string | null;
  outcome: { do: 'send' } | { do: 'replace'; id: string } | { do: 'already'; id: string } | { do: 'refuse'; message: string };
}
/** A name that is taken. */
export interface Clash {
  kind: 'file' | 'folder';
  name: string;
  /** A file one can add a version to: not one its source looks after, nor one of several by that name. */
  canReplace: boolean;
}
export type ClashChoice = 'keep' | 'replace' | 'add' | 'skip';

export interface PlanIo {
  maxBytes: number;
  /** What a folder in Kinote holds; null for the place of the drop. */
  list(folderId: string | null): Promise<ContentsItem[]>;
  /** One answer for each clash, or null when the person thinks better of it. */
  ask(clashes: Clash[]): Promise<ClashChoice[] | null>;
  /** A file's fingerprint, or null when the browser cannot make one. */
  hash(file: File): Promise<string | null>;
}

/** Why a file of this size is not even sent; null when it is fine. */
export function sizeRefusal(file: Pick<File, 'name' | 'size'>, maxBytes: number): string | null {
  if (file.size === 0) return 'The file is empty.';
  return file.size > maxBytes ? `${file.name} is ${formatBytes(file.size)}. Files can be up to ${formatBytes(maxBytes)}.` : null;
}

const MAX_FILES = 2_000;
const MAX_LEVELS = 20;
/** Files systems leave behind, which nobody means to upload. */
const isSystemFile = (name: string) => /^(\.ds_store|thumbs\.db|desktop\.ini|\._.*)$/i.test(name);
const keyOf = (path: string[]) => path.join('/');

/** "Menu.pdf" as "Menu (2).pdf", or the first number free. `taken` holds lower-case names. */
export function keepBothName(name: string, taken: ReadonlySet<string>): string {
  const dot = name.lastIndexOf('.');
  const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const base = stem.replace(/ \(\d+\)$/, '') || stem;
  for (let n = 2; ; n++) {
    const next = `${base} (${n})${ending}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

/** The folders of a drop, parents first, and its files without the system's own; or why it is too much. */
export function folderPlan(picked: Picked): { folders: PlannedFolder[]; files: Array<PickedFile & { index: number }> } | { refusal: string } {
  const files = picked.files.map((f, index) => ({ ...f, index })).filter((f) => !isSystemFile(f.file.name));
  if (files.length > MAX_FILES || picked.folders.length > MAX_FILES) return { refusal: 'That is more than 2,000 files. Upload fewer at a time.' };
  const folders = new Map<string, PlannedFolder>();
  const add = (path: string[]) => {
    for (let n = 1; n <= path.length; n++) {
      const key = keyOf(path.slice(0, n));
      const parent = n === 1 ? null : keyOf(path.slice(0, n - 1));
      if (!folders.has(key)) folders.set(key, { key, name: path[n - 1]!, parent, id: null, empty: true });
      if (parent !== null) folders.get(parent)!.empty = false;
    }
  };
  for (const path of [...files.map((f) => f.path), ...picked.folders]) {
    if (path.length > MAX_LEVELS) return { refusal: 'These folders go more than 20 levels deep.' };
    add(path);
  }
  for (const f of files) if (f.path.length > 0) folders.get(keyOf(f.path))!.empty = false;
  return { folders: [...folders.values()], files };
}

/**
 * Settles where everything goes and what it is called, asking once about folders and once about files whose name is taken.
 * Null when the person closes the question; throws a sentence when it is too much.
 */
export async function planUpload(picked: Picked, target: string | null, io: PlanIo): Promise<{ folders: PlannedFolder[]; files: PlannedFile[] } | null> {
  const plan = folderPlan(picked);
  if ('refusal' in plan) throw new Error(plan.refusal);
  // A folder that cannot be read just now: the upload itself says what is wrong, if anything is.
  const listing = (id: string | null) => io.list(id).catch(() => [] as ContentsItem[]);
  /** What each folder of the drop already holds, by key (null: the place of the drop). Folders to be made hold nothing. */
  const held = new Map<string | null, ContentsItem[]>([[null, await listing(target)]]);
  const pagesNamed = (items: ContentsItem[], name: string) => items.find((i) => i.kind === 'page' && i.title.toLowerCase() === name.toLowerCase());

  const top = plan.folders.filter((f) => f.parent === null);
  const folderClashes = top.filter((f) => pagesNamed(held.get(null)!, f.name));
  const folderAnswers = folderClashes.length ? await io.ask(folderClashes.map((f) => ({ kind: 'folder', name: f.name, canReplace: false }))) : [];
  if (!folderAnswers) return null;
  const folderNames = new Set(held.get(null)!.filter((i) => i.kind === 'page').map((i) => i.title.toLowerCase()));
  const skipped = new Set<string>();
  const folders: PlannedFolder[] = [];
  for (const f of plan.folders) {
    if (f.parent !== null && skipped.has(f.parent)) {
      skipped.add(f.key);
      continue;
    }
    const existing = pagesNamed(held.get(f.parent) ?? [], f.name);
    const answer = f.parent === null ? (existing ? folderAnswers[folderClashes.indexOf(f)] : 'keep') : 'add';
    if (answer === 'skip') {
      skipped.add(f.key);
      continue;
    }
    if (existing && answer === 'add') {
      held.set(f.key, await listing(existing.id));
      folders.push({ ...f, id: existing.id });
      continue;
    }
    const name = existing ? keepBothName(f.name, folderNames) : f.name;
    if (f.parent === null) folderNames.add(name.toLowerCase());
    folders.push({ ...f, name });
  }

  // Files: what cannot go, what is there already, then what to ask about.
  const settled: PlannedFile[] = [];
  const clashes: Array<{ at: number; clash: Clash; same: ContentsItem[] }> = [];
  for (const { file, path, index } of plan.files) {
    const folder = path.length ? keyOf(path) : null;
    if (folder !== null && skipped.has(folder)) continue;
    const planned: PlannedFile = { index, file, name: file.name, folder, outcome: { do: 'send' } };
    settled.push(planned);
    const refused = sizeRefusal(file, io.maxBytes);
    if (refused) planned.outcome = { do: 'refuse', message: refused };
    else {
      const same = (held.get(folder) ?? []).filter((i) => i.kind === 'file' && i.title.toLowerCase() === file.name.toLowerCase());
      if (same.length === 0) continue;
      const twins = same.filter((i) => i.contentHash !== null && (i.sizeBytes === null || i.sizeBytes === file.size));
      const hash = twins.length ? await io.hash(file) : null;
      const twin = hash === null ? undefined : twins.find((i) => i.contentHash === hash);
      if (twin) planned.outcome = { do: 'already', id: twin.id };
      else clashes.push({ at: settled.length - 1, same, clash: { kind: 'file', name: file.name, canReplace: same.length === 1 && !same[0]!.fromSource } });
    }
  }
  const answers = clashes.length ? await io.ask(clashes.map((c) => c.clash)) : [];
  if (!answers) return null;
  const answerAt = new Map(clashes.map((c, n) => [c.at, { answer: answers[n]!, same: c.same }]));

  const taken = new Map<string | null, Set<string>>();
  const namesIn = (folder: string | null) => {
    if (!taken.has(folder)) taken.set(folder, new Set((held.get(folder) ?? []).filter((i) => i.kind === 'file').map((i) => i.title.toLowerCase())));
    return taken.get(folder)!;
  };
  const replaced = new Set<string>();
  const files: PlannedFile[] = [];
  for (const [at, planned] of settled.entries()) {
    const clash = answerAt.get(at);
    if (clash?.answer === 'skip') continue;
    if (clash?.answer === 'replace' && !replaced.has(clash.same[0]!.id)) {
      // A second file of that name in the same drop is kept beside it, not put over the first.
      replaced.add(clash.same[0]!.id);
      planned.outcome = { do: 'replace', id: clash.same[0]!.id };
    } else if (planned.outcome.do === 'send') {
      const names = namesIn(planned.folder);
      if (names.has(planned.name.toLowerCase())) planned.name = keepBothName(planned.name, names);
      names.add(planned.name.toLowerCase());
    }
    files.push(planned);
  }
  return { folders, files };
}
