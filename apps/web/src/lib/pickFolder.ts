import type { Picked } from './uploadPlan.js';

/** Reading stops here: the plan refuses more anyway, and a whole disk would take minutes. */
const ENOUGH = 2_001;
const DEEP_ENOUGH = 21;

/** What a file or folder chooser gave; a chosen folder's files carry the path inside it. */
export function readInput(files: Iterable<File>): Picked {
  return { files: Array.from(files, (file) => ({ file, path: (file.webkitRelativePath || '').split('/').slice(0, -1) })), folders: [] };
}

/** What a drop or a paste holds, folders opened. The browser empties the drop once this returns to it, so the entries are taken first. */
export async function readDrop(data: DataTransfer): Promise<Picked> {
  const plain = Array.from(data.files);
  const entries = Array.from(data.items ?? [])
    .filter((i) => i.kind === 'file')
    .map((i) => ({ entry: i.webkitGetAsEntry?.() ?? null, file: i.getAsFile() }));
  if (!entries.some((e) => e.entry?.isDirectory)) return readInput(plain.length ? plain : entries.flatMap((e) => e.file ?? []));

  const out: Picked = { files: [], folders: [] };
  const unread: string[] = [];
  const walk = async (entry: FileSystemEntry, path: string[]): Promise<void> => {
    if (out.files.length >= ENOUGH || out.folders.length >= ENOUGH) return;
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)));
      if (file) out.files.push({ file, path });
      else unread.push(entry.name);
      return;
    }
    const own = [...path, entry.name];
    out.folders.push(own);
    if (own.length >= DEEP_ENOUGH) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // A reader gives a hundred at a time, and nothing once it is through.
    for (;;) {
      const some = await new Promise<FileSystemEntry[] | null>((resolve) => reader.readEntries(resolve, () => resolve(null)));
      if (!some) return void unread.push(entry.name);
      if (some.length === 0) return;
      for (const child of some) await walk(child, own);
    }
  };
  for (const { entry, file } of entries) {
    if (entry) await walk(entry, []);
    else if (file) out.files.push({ file, path: [] });
  }
  return unread.length > 0 ? { ...out, unread } : out;
}

/** A picture copied from a screen or a page arrives as "image.png", every time: it is called after when it was pasted. */
export function namePasted(files: readonly File[], now: Date): File[] {
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
  return files.map((f) => {
    const ending = /^image(\.\w+)$/i.exec(f.name)?.[1];
    return ending ? new File([f], `Picture ${stamp}${ending}`, { type: f.type }) : f;
  });
}
