import { describe, expect, it, vi } from 'vitest';
import { itemMenu } from '../src/lib/itemMenu.js';

const nothing = () => undefined;
const labels = (items: ReturnType<typeof itemMenu>) => items.map((i) => i.label);

describe('the menu of a page or a file', () => {
  it('has one order, whatever order things are given in', () => {
    expect(labels(itemMenu({ delete: nothing, history: nothing, download: nothing, move: nothing, rename: nothing, details: nothing, copyLink: nothing }))).toEqual([
      'Rename',
      'Move to…',
      'Download',
      'Copy link',
      'Details',
      'History',
      'Delete',
    ]);
    expect(labels(itemMenu({ search: nothing, withdraw: nothing, updateSearch: nothing, comments: nothing, newVersion: nothing, capture: nothing, collection: nothing }))).toEqual([
      'Upload new version',
      'Comments',
      'Update search now',
      'Capture here',
      'Search this space',
      'Turn into a collection',
      'Take out of search…',
    ]);
  });

  it('leaves out what may not be done', () => {
    expect(labels(itemMenu({ rename: false, move: undefined, copyLink: nothing }))).toEqual(['Copy link']);
    expect(itemMenu({})).toEqual([]);
  });

  it('keeps kinds of things apart, and Delete by itself in red', () => {
    const items = itemMenu({ rename: nothing, copyLink: nothing, details: nothing, history: nothing, search: nothing, delete: nothing });
    expect(items.filter((i) => i.apart).map((i) => i.label)).toEqual(['Details', 'Search this space', 'Delete']);
    expect(items.filter((i) => i.danger).map((i) => i.label)).toEqual(['Delete']);
    expect(itemMenu({ delete: nothing })[0]!.apart).toBe(false);
  });

  it('does what was given for it, and shows its key', () => {
    const rename = vi.fn();
    const [item] = itemMenu({ rename }, { rename: 'F2' });
    expect(item!.hint).toBe('F2');
    item!.onSelect();
    expect(rename).toHaveBeenCalledOnce();
  });
});
