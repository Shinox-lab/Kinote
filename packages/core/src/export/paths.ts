import path from 'node:path';

/** Longest file or folder name an export writes, before its extension. */
const MAX_NAME = 120;
/** Characters no file name may hold on Windows, macOS or Linux, and control characters. */
const ILLEGAL = /[/\\:*?"<>|\u0000-\u001f\u007f]/g;
/** Windows device names, reserved with any extension and in any case. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A title made safe as a file or folder name everywhere; `Untitled` when nothing is left. */
export function safeName(title: string): string {
  let name = title.replace(ILLEGAL, ' ').replace(/\s+/g, ' ').trim();
  name = [...name].slice(0, MAX_NAME).join('').replace(/[. ]+$/, '');
  if (name === '') return 'Untitled';
  if (RESERVED.test(name)) name = `_${name}`.slice(0, MAX_NAME);
  return name;
}

/**
 * Hands out unique paths: one claim per (folder, name), compared ignoring
 * case (macOS and Windows file systems do), a collision numbered ` (2)`,
 * ` (3)` in claim order. `base` must already be a `safeName`.
 */
export class PathAllocator {
  private readonly taken = new Set<string>();

  /** A page's `.md` file and the folder beside it for what is inside, both free: no disk holds a file and a folder of one name. */
  claimPage(folder: string, base: string): { path: string; folder: string } {
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base} (${n})`;
      const own = folder ? `${folder}/${name}` : name;
      const keys = [own, `${own}.md`].map((k) => k.toLowerCase());
      if (keys.some((k) => this.taken.has(k))) continue;
      for (const k of keys) this.taken.add(k);
      return { path: `${own}.md`, folder: own };
    }
  }

  claim(folder: string, base: string, ext: string): string {
    const suffix = ext ? `.${ext}` : '';
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base} (${n})`;
      const full = folder ? `${folder}/${name}${suffix}` : `${name}${suffix}`;
      const key = full.toLowerCase();
      if (!this.taken.has(key)) {
        this.taken.add(key);
        return full;
      }
    }
  }
}

/** A path segment encoded for a Markdown link destination (parentheses too, so the link stays whole). */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/** The relative, URL-encoded link from the file `fromFile` to the file `toFile` (both zip paths). */
export function relativeLink(fromFile: string, toFile: string): string {
  const rel = path.posix.relative(path.posix.dirname(fromFile), toFile);
  return rel.split('/').map((s) => (s === '..' ? s : encodeSegment(s))).join('/');
}
