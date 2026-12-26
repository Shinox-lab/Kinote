import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { createServerEditor, type BlockLike } from '@kinote/shared';
import { encodeBlocksYDoc, formattingLost, markdownBlocks, pageBlocksMarkdown, planPageReplace, type PagePart } from '../src/index.js';

const editor = createServerEditor();
/** Blocks as a live page holds them. */
const live = (blocks: unknown[]): BlockLike[] => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, encodeBlocksYDoc('t', blocks as BlockLike[]));
  return editor.yDocToBlocks(doc, 'document-store') as BlockLike[];
};
const page = async (markdown: string) => live(await markdownBlocks(markdown));
const text = (t: string, styles = {}) => [{ type: 'text', text: t, styles }];
const p = (id: string, t: string, extra: object = {}) => ({ id, type: 'paragraph', props: {}, content: t ? text(t) : [], children: [], ...extra });

/** The blocks a plan makes of `current`. */
const applied = (current: BlockLike[], parts: PagePart[]) => parts.map((x) => ('keep' in x ? current.find((b) => b.id === x.keep)! : x.block));
const kept = (parts: PagePart[]) => parts.flatMap((x) => ('keep' in x ? [x.keep] : []));
const written = (parts: PagePart[]) => parts.flatMap((x) => ('block' in x ? [x.block] : []));

describe('planPageReplace', () => {
  test('the text the page already has is unchanged, in any style', async () => {
    const current = await page('* one\n\n* two\n\nWords.');
    const plan = await planPageReplace(current, '- one\n- two\n\nWords.\n');
    expect(plan.unchanged).toBe(true);
    expect(plan.markdown).toBe('* one\n\n* two\n\nWords.');
  });

  test('only the changed paragraph is written, under its old id', async () => {
    const current = await page('First.\n\nSecond.\n\nThird.');
    const plan = await planPageReplace(current, 'First.\n\nSecond, changed.\n\nThird.');
    expect(plan.unchanged).toBe(false);
    expect(kept(plan.parts)).toEqual([current[0]!.id, current[2]!.id]);
    expect(written(plan.parts).map((b) => b.id)).toEqual([current[1]!.id]);
    expect(await pageBlocksMarkdown(applied(current, plan.parts))).toBe('First.\n\nSecond, changed.\n\nThird.');
  });

  test('formatting Markdown cannot carry survives in the blocks that did not change', async () => {
    const current = live([
      p('u', '', { content: text('Underlined', { underline: true }) }),
      p('indent', 'Parent', { children: [p('child', 'Child')] }),
      { id: 'img', type: 'image', props: { url: '/api/v1/files/x', name: 'a.png', caption: 'Front door' }, children: [] },
      { id: 'call', type: 'callout', props: { emoji: '💡' }, content: text('Note this'), children: [] },
      p('gap', ''),
      p('last', 'Old end.'),
    ]);
    const before = await pageBlocksMarkdown(current);
    const plan = await planPageReplace(current, before.replace('Old end.', 'New end.'));
    expect(kept(plan.parts)).toEqual(['u', 'indent', 'img', 'call', 'gap']);
    expect(await pageBlocksMarkdown(applied(current, plan.parts))).toBe(before.replace('Old end.', 'New end.'));
  });

  /** Blocks as people type them, whose Markdown reads back a little differently. */
  const typed = {
    'a web address': p('c', 'See https://example.com/prices today'),
    'an email address': p('c', 'Write to me@example.com'),
    'a dash at the start': p('c', '- not a list'),
    'a tag': p('c', '<b>x</b>'),
    'bold code': p('c', '', { content: text('x', { code: true, bold: true }) }),
    'a toggle': { id: 'c', type: 'toggleListItem', props: {}, content: text('More'), children: [p('k', 'Inside')] },
  };
  test.each(Object.entries(typed))('a page with %s: its own text is unchanged, and an edit elsewhere keeps every other block', async (_name, block) => {
    const current = live([block, p('u', '', { content: text('Underlined', { underline: true }) }), p('last', 'Old end.')]);
    const read = await pageBlocksMarkdown(current);
    expect(await planPageReplace(current, read)).toMatchObject({ unchanged: true, markdown: read });
    const plan = await planPageReplace(current, read.replace('Old end.', 'New end.'));
    expect(kept(plan.parts)).toEqual(['c', 'u']);
    expect(plan.markdown).toBe(read.replace('Old end.', 'New end.'));
    expect(await pageBlocksMarkdown(applied(current, plan.parts))).toBe(plan.markdown);
  });

  test('dropping a nested item drops it', async () => {
    const current = await page('* one\n  * inner\n* two');
    const plan = await planPageReplace(current, '* one\n* two');
    expect(await pageBlocksMarkdown(applied(current, plan.parts))).toBe('* one\n\n* two');
  });

  test('a list that starts at another number is written, not taken for the same', async () => {
    const current = await page('1. a\n2. b');
    const plan = await planPageReplace(current, '5. a\n6. b');
    expect(plan.unchanged).toBe(false);
    expect(await pageBlocksMarkdown(applied(current, plan.parts))).toBe('5. a\n\n6. b');
  });

  test('a blank line goes with the text around it', async () => {
    const current = live([p('a', 'One.'), p('gap', ''), p('b', 'Two.'), p('gap2', ''), p('c', 'Three.')]);
    expect(kept((await planPageReplace(current, 'Something else.\n\nThree.')).parts)).toEqual(['gap2', 'c']);
  });

  test('no two blocks share an id, nested ones included', async () => {
    const current = await page('* a\n  * b\n* c');
    const plan = await planPageReplace(current, '* x\n  * b\n* y\n  * b\n* c');
    const ids = applied(current, plan.parts).flatMap(function all(b: BlockLike): string[] {
      return [b.id, ...(b.children ?? []).flatMap(all)];
    });
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('whatever is sent, the page then reads as that text', async () => {
    const lines = ['Alpha.', '# Head', '* item\n  * inner', '1. first\n2. second', '| A | B |\n| - | - |\n| 1 | 2 |', '> quote', 'Alpha.', '```\ncode\n```', '欢迎 **RM 120**'];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const make = () => Array.from({ length: 1 + next(7) }, () => lines[next(lines.length)]!).join('\n\n');
    for (let i = 0; i < 40; i++) {
      const current = await page(make());
      const wanted = make();
      const plan = await planPageReplace(current, wanted);
      const target = await pageBlocksMarkdown(await markdownBlocks(wanted));
      expect(target).not.toBe('');
      expect(plan.markdown).toBe(target);
      if (!plan.unchanged) expect(await pageBlocksMarkdown(applied(current, plan.parts)), `${i}: ${wanted}`).toBe(target);
    }
  });

  test('text with no blocks is empty', async () => {
    expect((await planPageReplace(await page('One.'), ' \n ')).markdown).toBe('');
  });
});

describe('formattingLost', () => {
  test('false for what Markdown carries, whatever its ids', async () => {
    expect(await formattingLost(await page('# A\n\n* one\n  * two\n\n1. x\n\n**b** [l](https://example.com)\n\n| A |\n| - |\n| 1 |'))).toBe(false);
    expect(await formattingLost(live([p('a', 'One.'), p('gap', ''), p('b', 'Two.')]))).toBe(false);
  });
  test('false for an address that was typed and not made a link', async () => {
    expect(await formattingLost(live([p('a', 'See https://example.com/prices or www.example.com, or write to me@example.com today')]))).toBe(false);
  });
  test('false whatever order the stored keys are in', async () => {
    const turn = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(turn) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([key, x]) => [key, turn(x)])) : v;
    const blocks = turn(await page('**b** [l](https://example.com)\n\n| A |\n| - |\n| 1 |')) as BlockLike[];
    expect(await formattingLost(blocks)).toBe(false);
  });
  test('true for colour, underline, centring, captions and indents', async () => {
    for (const block of [
      p('a', '', { content: text('x', { textColor: 'red' }) }),
      p('a', '', { content: text('x', { underline: true }) }),
      p('a', 'x', { props: { textAlignment: 'center' } }),
      p('a', 'x', { children: [p('b', 'y')] }),
      { id: 'i', type: 'image', props: { url: '/api/v1/files/x', name: 'a.png', caption: 'c' }, children: [] },
    ]) {
      expect(await formattingLost(live([block])), JSON.stringify(block)).toBe(true);
    }
  });
});
