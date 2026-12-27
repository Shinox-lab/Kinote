import { describe, expect, test } from 'vitest';
import {
  PAGE_WIDTH_KEY,
  PAGE_WIDTH_OPTIONS,
  loadPageWidth,
  pageWidthClass,
  savePageWidth,
} from '../src/lib/pageUi.js';

describe('page width', () => {
  test('a page is read at one width, or has all there is', () => {
    expect(pageWidthClass('default')).toContain('max-w-[720px]');
    expect(pageWidthClass('full')).not.toContain('max-w-');
  });

  test('the menu offers the two widths', () => {
    expect(PAGE_WIDTH_OPTIONS.map((o) => [o.value, o.label])).toEqual([
      ['default', 'Reading'],
      ['full', 'Full'],
    ]);
  });
});

describe('remembered page width', () => {
  test('loads the stored width and defaults to the reading column', () => {
    expect(loadPageWidth({ getItem: (k) => (k === PAGE_WIDTH_KEY ? 'full' : null) })).toBe('full');
    // One of three widths once.
    expect(loadPageWidth({ getItem: () => 'wide' })).toBe('full');
    expect(loadPageWidth({ getItem: () => null })).toBe('default');
    expect(loadPageWidth({ getItem: () => 'huge' })).toBe('default');
    expect(
      loadPageWidth({
        getItem: () => {
          throw new Error('blocked');
        },
      })
    ).toBe('default');
  });

  test('saves the width under its key and swallows a throwing storage', () => {
    const written: Record<string, string> = {};
    savePageWidth('full', { setItem: (k, v) => void (written[k] = v) });
    expect(written).toEqual({ [PAGE_WIDTH_KEY]: 'full' });
    expect(() =>
      savePageWidth('full', {
        setItem: () => {
          throw new Error('quota');
        },
      })
    ).not.toThrow();
  });
});
