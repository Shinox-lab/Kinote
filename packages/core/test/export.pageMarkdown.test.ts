import { describe, test, expect } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { FieldDef } from '@kinote/contracts';
import { pageToMarkdown, frontMatter, fieldValueForExport, type LinkContext } from '../src/export/pageMarkdown.js';

const LAPTOP = '11111111-1111-4111-8111-111111111111';
const SECRET = '22222222-2222-4222-8222-222222222222';
const PNG = '33333333-3333-4333-8333-333333333333';
const PDF = '44444444-4444-4444-8444-444444444444';
const COLL = '55555555-5555-4555-8555-555555555555';
const DANA = '66666666-6666-4666-8666-666666666666';

const paths: Record<string, string> = {
  [LAPTOP]: 'Eng/Onboarding/Laptop setup.md',
  [PNG]: 'Eng/Onboarding/shot.png',
  [PDF]: 'Eng/Onboarding/spec.pdf',
  [COLL]: 'Eng/Customers.md',
};
const ctx = (over: Partial<LinkContext> = {}): LinkContext => ({
  fromPath: 'Eng/Onboarding.md',
  pathOf: (id) => paths[id],
  mimeOf: (id) => (id === PNG ? 'image/png' : id === PDF ? 'application/pdf' : undefined),
  titleOf: (id) => (id === LAPTOP ? 'Laptop setup' : undefined),
  userName: (id) => (id === DANA ? 'Dana Lee' : undefined),
  groupName: () => 'Design',
  drawingPath: (id, ext) => `Eng/Onboarding/Flow.${ext}`,
  hasSvg: () => true,
  ...over,
});
const text = (t: string) => ({ type: 'text', text: t, styles: {} });
const para = (id: string, content: unknown[]) => ({ id, type: 'paragraph', props: {}, content, children: [] });

/** Pages go out as standard Markdown whose links are relative paths inside the zip. */
describe('pageToMarkdown', () => {
  test('page link becomes a relative link', async () => {
    const { body } = await pageToMarkdown([para('a', [text('See '), { type: 'pageLink', props: { documentId: LAPTOP, title: 'Laptop setup' } }])], ctx());
    expect(body).toContain('[Laptop setup](Onboarding/Laptop%20setup.md)');
  });

  test('link to an unexported page becomes its text and is reported', async () => {
    const { body, unresolved } = await pageToMarkdown([para('a', [{ type: 'pageLink', props: { documentId: SECRET, title: 'Secret plan' } }])], ctx());
    expect(body).toContain('Secret plan');
    expect(body).not.toContain('](');
    expect(unresolved).toEqual([{ targetId: SECRET, text: 'Secret plan' }]);
  });

  test('old [[id]] text resolves', async () => {
    const { body } = await pageToMarkdown([para('a', [text(`Read [[${LAPTOP}]] first`)])], ctx());
    expect(body).toContain('[Laptop setup](Onboarding/Laptop%20setup.md)');
    expect(body).not.toContain('[[');
  });

  test('mention becomes @Name', async () => {
    const { body } = await pageToMarkdown([para('a', [{ type: 'mention', props: { userId: DANA, name: 'Dana' } }, text(' please check')])], ctx());
    expect(body).toContain('@Dana Lee please check');
  });

  test('image file embed becomes an image', async () => {
    const { body } = await pageToMarkdown([{ id: 'f', type: 'fileEmbed', props: { documentId: PNG, name: 'shot.png', error: '' }, children: [] }], ctx());
    expect(body).toContain('![shot.png](Onboarding/shot.png)');
  });

  test('other file embed becomes a link', async () => {
    const { body } = await pageToMarkdown([{ id: 'f', type: 'fileEmbed', props: { documentId: PDF, name: 'spec.pdf', error: '' }, children: [] }], ctx());
    expect(body).toContain('[spec.pdf](Onboarding/spec.pdf)');
    expect(body).not.toContain('![');
  });

  test("a caption is the picture's or the link's text", async () => {
    const embed = (id: string, documentId: string) => ({ id, type: 'fileEmbed', props: { documentId, name: 'x', error: '', caption: 'The front desk' }, children: [] });
    const { body } = await pageToMarkdown([embed('f', PNG), embed('g', PDF)], ctx());
    expect(body).toContain('![The front desk](Onboarding/shot.png)');
    expect(body).toContain('[The front desk](Onboarding/spec.pdf)');
  });

  test('collection view becomes a link to the collection', async () => {
    const { body } = await pageToMarkdown([{ id: 'v', type: 'collectionView', props: { collectionId: COLL, title: 'Customers' }, children: [] }], ctx());
    expect(body).toContain('[Customers](Customers.md)');
  });

  test('drawing with svg shows image and links the .excalidraw', async () => {
    const { body } = await pageToMarkdown([{ id: 'd', type: 'drawing', props: { drawingId: 'dr1', title: 'Flow', height: 480, text: '' }, children: [] }], ctx());
    expect(body).toContain('![Flow](Onboarding/Flow.svg)');
    expect(body).toContain('(Onboarding/Flow.excalidraw)');
  });

  test('drawing without svg only links the .excalidraw', async () => {
    const { body } = await pageToMarkdown([{ id: 'd', type: 'drawing', props: { drawingId: 'dr1', title: 'Flow', height: 480, text: '' }, children: [] }], ctx({ hasSvg: () => false }));
    expect(body).not.toContain('.svg');
    expect(body).toContain('(Onboarding/Flow.excalidraw)');
  });

  test('callout becomes an Obsidian callout', async () => {
    const { body } = await pageToMarkdown([{ id: 'c', type: 'callout', props: { emoji: '💡' }, content: [text('Mind the gap')], children: [] }], ctx());
    expect(body).toContain('> [!note] 💡 Mind the gap');
  });

  test('links nested in children and table cells are rewritten', async () => {
    const link = { type: 'pageLink', props: { documentId: LAPTOP, title: 'Laptop setup' } };
    const blocks = [
      { ...para('p', [text('Parent')]), children: [para('c', [link])] },
      { id: 't', type: 'table', props: {}, content: { type: 'tableContent', columnWidths: [null], rows: [{ cells: [{ type: 'tableCell', props: {}, content: [link] }] }] }, children: [] },
    ];
    const { body } = await pageToMarkdown(blocks, ctx());
    expect(body.match(/\]\(Onboarding\/Laptop%20setup\.md\)/g)?.length).toBe(2);
  });
});

describe('frontMatter', () => {
  test('round-trips through yaml.parse', () => {
    const fm = frontMatter({ title: '# Plan: phase 2', kinote_id: LAPTOP, tags: ['a', 'b'], done: true });
    expect(fm.startsWith('---\n')).toBe(true);
    expect(fm.endsWith('---\n')).toBe(true);
    expect(parseYaml(fm.slice(4, -4))).toEqual({ title: '# Plan: phase 2', kinote_id: LAPTOP, tags: ['a', 'b'], done: true });
  });
});

describe('fieldValueForExport', () => {
  const def = (type: FieldDef['type'], options: FieldDef['options'] = {}): FieldDef => ({ id: 'f', name: 'F', type, options, position: 'a0' });
  const choices = { choices: [{ id: 'c1', name: 'Signed', color: 'green' as const }, { id: 'c2', name: 'Lost', color: 'red' as const }] };
  const names = { user: (id: string) => (id === DANA ? 'Dana Lee' : undefined), pagePath: (id: string) => paths[id], pageTitle: (id: string) => (id === LAPTOP ? 'Laptop setup' : 'Secret plan') };
  const v = (d: FieldDef, raw: unknown) => fieldValueForExport(d, raw, names, 'Eng/Customers/Acme.md');

  test('text', () => expect(v(def('text'), 'Hello')).toBe('Hello'));
  test('number', () => expect(v(def('number'), 42)).toBe(42));
  test('checkbox', () => expect(v(def('checkbox'), true)).toBe(true));
  test('date, and a range', () => {
    expect(v(def('date'), { start: '2026-03-02' })).toBe('2026-03-02');
    expect(v(def('date'), { start: '2026-03-02', end: '2026-03-05' })).toBe('2026-03-02/2026-03-05');
  });
  test('select by label', () => expect(v(def('select', choices), 'c1')).toBe('Signed'));
  test('multi_select as labels', () => expect(v(def('multi_select', choices), ['c1', 'c2'])).toEqual(['Signed', 'Lost']));
  test('person by name', () => expect(v(def('person'), [DANA])).toEqual(['Dana Lee']));
  test('page as a relative link, or its title when not exported', () => {
    expect(v(def('page'), [LAPTOP, SECRET])).toEqual(['[Laptop setup](../Onboarding/Laptop%20setup.md)', 'Secret plan']);
  });
  test('an ill-typed value is left out', () => expect(v(def('number'), 'nope')).toBeUndefined());
});
