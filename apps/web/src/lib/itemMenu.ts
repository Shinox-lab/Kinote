import type { MenuItem } from '../components/ui/Menu.js';

// What can be done with a page or a file, in the one order every menu has: on its own screen, in a list, in the sidebar,
// over a preview. Kinds of things are kept apart by a line.

const KINDS = [
  [
    ['open', 'Open'],
    ['rename', 'Rename'],
    ['move', 'Move to…'],
    ['download', 'Download'],
    ['copyLink', 'Copy link'],
    ['newVersion', 'Upload new version'],
  ],
  [
    ['details', 'Details'],
    ['comments', 'Comments'],
    ['history', 'History'],
  ],
  [
    ['updateSearch', 'Update search now'],
    ['capture', 'Capture here'],
    ['search', 'Search this space'],
    ['collection', 'Turn into a collection'],
    ['uncollection', 'Turn back into a page…'],
    ['readAgain', 'Try reading it again'],
    ['putBack', 'Put back in search'],
    ['withdraw', 'Take out of search…'],
    ['restore', 'Restore'],
    ['dismiss', 'Remove it here too'],
  ],
  [['delete', 'Delete']],
] as const;

export type Act = (typeof KINDS)[number][number][0];

/** The menu for what `can` holds something to do for; `hints` are the keys that do the same. */
export function itemMenu(can: Partial<Record<Act, (() => void) | false>>, hints: Partial<Record<Act, string>> = {}): MenuItem[] {
  const out: MenuItem[] = [];
  for (const kind of KINDS) {
    let first = out.length > 0;
    for (const [act, label] of kind) {
      const onSelect = can[act];
      if (!onSelect) continue;
      out.push({ label, onSelect, hint: hints[act], danger: act === 'delete', apart: first });
      first = false;
    }
  }
  return out;
}
