// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { findPictures, pictureName, picturesIn, type FolderFile } from '../src/viewers/markdownPictures.js';
import { markdownToHtml, sanitizeHtml } from '../src/viewers/sanitize.js';

const file = (title: string, o: Partial<FolderFile> = {}): FolderFile => ({ kind: 'file', title, versionId: `v-${title}`, sizeBytes: 10, ...o });

describe('the name a picture has in Markdown', () => {
  test.each([
    ['desk.png', 'desk.png'],
    ['./desk.png', 'desk.png'],
    ['images/Front%20desk.png', 'Front desk.png'],
    ['..\\images\\desk.png', 'desk.png'],
    ['desk.png?raw=1#top', 'desk.png'],
    ['100%.png', '100%.png'],
  ])('%s is the file %s', (href, name) => expect(pictureName(href)).toBe(name));

  test.each([['https://a.example/x.png'], ['HTTP://a.example/x.png'], ['//a.example/x.png'], ['\\\\a.example\\x.png'], ['data:image/png;base64,AAAA'], ['images/'], ['']])('%s is no file of the folder', (href) =>
    expect(pictureName(href)).toBeNull()
  );

  test('each is asked for once, in the order they come, and code is no picture', () => {
    expect(picturesIn('![a](b.png) ![x](https://a.example/x.png)\n\n- ![c](a.png) ![d](./b.png)\n\n`![e](no.png)`')).toEqual(['b.png', 'a.png', './b.png']);
  });
});

describe('finding them in the folder', () => {
  test('by name, capitals making no difference unless two files differ only in them', () => {
    const found = findPictures(['Desk.PNG', 'b.png'], [file('desk.png'), file('B.png'), file('b.png')]);
    expect([...found].map(([href, f]) => [href, f && f !== 'unshown' ? f.versionId : f])).toEqual([['Desk.PNG', 'v-desk.png'], ['b.png', 'v-b.png']]);
  });
  test('one that is not there is missing; a page, another kind of file, or one nobody published is not a picture to show', () => {
    const found = findPictures(
      ['gone.png', 'page.png', 'plan.svg', 'draft.png'],
      [file('page.png', { kind: 'page', versionId: null }), file('plan.svg'), file('draft.png', { versionId: null })]
    );
    expect([...found.values()]).toEqual([null, null, 'unshown', 'unshown']);
  });
  test('no more than a hundred and 30 MB', () => {
    const many = Array.from({ length: 101 }, (_, i) => `${i}.png`);
    expect([...findPictures(many, many.map((n) => file(n))).values()].filter((f) => f === 'unshown')).toHaveLength(1);
    const big = findPictures(['a.png', 'b.png', 'c.png'], [file('a.png', { sizeBytes: 20e6 }), file('b.png', { sizeBytes: 20e6 }), file('c.png', { sizeBytes: 5e6 })]);
    expect([...big.values()].map((f) => f === 'unshown')).toEqual([false, true, false]);
  });
});

describe('Markdown with its pictures', () => {
  const body = (html: string, made?: ReadonlyMap<string, string>) => new DOMParser().parseFromString(sanitizeHtml(html, made), 'text/html').body;
  const source = '![Desk](desk.png)\n\n![Map](https://a.example/map.png)\n\n![](https://a.example/x.png)\n\n![Plan](img/plan.png)\n\n![](a.svg)';

  test('one that is here shows; one from the web, a missing one and one that cannot show say so', () => {
    const made = new Map([['desk.png', 'blob:http://k/1']]);
    const html = markdownToHtml(source, { shown: made, missing: new Set(['img/plan.png']), unshown: new Set(['a.svg']) });
    const out = body(html, made);
    expect(out.querySelectorAll('img')).toHaveLength(1);
    expect(out.querySelector('img')!.getAttribute('src')).toBe('blob:http://k/1');
    expect([...out.querySelectorAll('p')].slice(1).map((p) => p.textContent)).toEqual([
      'Picture from the web, not shown: Map',
      'Picture from the web, not shown',
      'Picture not found in this folder: plan.png',
      'Picture not shown: a.svg',
    ]);
  });

  test('while they are looked for, and where there is no folder to look in, their words stand there', () => {
    expect(body(markdownToHtml('![Desk](desk.png)', { shown: new Map(), missing: new Set(), unshown: new Set() })).textContent!.trim()).toBe('Desk');
    expect(body(markdownToHtml('![Desk](desk.png)')).textContent!.trim()).toBe('Desk');
  });

  test('nothing in a name or its words becomes markup', () => {
    const none = { shown: new Map<string, string>(), missing: new Set(['<b onclick=x()>.png']), unshown: new Set<string>() };
    const out = body(markdownToHtml('![<i>q</i>](<<b onclick=x()>.png>) ![<script>x</script>](https://a.example/x.png)', none));
    expect(out.querySelector('b, i, script')).toBeNull();
  });
});
