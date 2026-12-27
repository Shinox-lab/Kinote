// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { zip } from '../../../e2e/fixtures.js';
import { docxToHtml, pictureType } from '../src/viewers/docx.js';

// A Word file with pictures is common. They come beside the markup, never inside it as base64: a few megabytes of
// photos would push the markup past the size limit and lose the whole preview.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytesOf = (start: number[], length = 64) => Buffer.concat([Buffer.from(start), Buffer.alloc(length - start.length, 1)]);

const picture = (n: number, how = `r:embed="rId${n}"`) =>
  `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="${n + 1}" name="P" descr="Picture ${n}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip ${how}/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

/** A document of one line and these pictures; `linked`: one more that is only an address. */
function word(pictures: Buffer[], linked?: string): ArrayBuffer {
  const image = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
  const files = zip({
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pictures
      .map((_, n) => `<Relationship Id="rId${n}" Type="${image}" Target="media/p${n}.png"/>`)
      .join('')}${linked ? `<Relationship Id="rIdLink" Type="${image}" Target="${linked}" TargetMode="External"/>` : ''}</Relationships>`,
    ...Object.fromEntries(pictures.map((bytes, n) => [`word/media/p${n}.png`, bytes])),
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body><w:p><w:r><w:t>Hello text</w:t></w:r></w:p>${pictures.map((_, n) => picture(n)).join('')}${linked ? picture(99, 'r:link="rIdLink"') : ''}</w:body></w:document>`,
  });
  return files.buffer.slice(files.byteOffset, files.byteOffset + files.byteLength) as ArrayBuffer;
}
const read = (bytes: ArrayBuffer) => docxToHtml(bytes, { buffer: Buffer.from(bytes) });
const images = (html: string) => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('img')];

describe('docxToHtml', () => {
  test('pictures come beside the markup, with their bytes, their kind and the words for them', async () => {
    const png = bytesOf(PNG, 1_600_000);
    const jpeg = bytesOf([0xff, 0xd8, 0xff, 0xe0]);
    const { html, pictures } = await read(word([png, jpeg]));
    expect(html).toContain('Hello text');
    expect(html).not.toContain('base64');
    expect(html.length).toBeLessThan(1000);
    const shown = images(html);
    expect(shown.map((i) => i.alt)).toEqual(['Picture 0', 'Picture 1']);
    const [first, second] = shown.map((i) => pictures.get(i.getAttribute('src')!)!);
    // What it is, by its own bytes: the file calls both PNG.
    expect([first!.type, second!.type]).toEqual(['image/png', 'image/jpeg']);
    expect(Buffer.from(first!.bytes).equals(png)).toBe(true);
  });

  test('anything else is left out, and so is a picture that is only an address; the text stays', async () => {
    const { html, pictures } = await read(word([Buffer.from('<svg onload="x()"/>'), bytesOf(PNG)], 'https://evil.example/x.png'));
    expect(html).toContain('Hello text');
    expect(pictures.size).toBe(1);
    expect(images(html).filter((i) => pictures.has(i.getAttribute('src') ?? '')).map((i) => i.alt)).toEqual(['Picture 1']);
    expect(html).not.toContain('evil.example');
  });

  test('no more than a hundred pictures', async () => {
    const { pictures } = await read(word(Array.from({ length: 105 }, () => bytesOf(PNG))));
    expect(pictures.size).toBe(100);
  });

  test('no more than 30 MB of them: one that does not fit is left out, a smaller one after it is not', async () => {
    const MB = 1024 * 1024;
    const { pictures } = await read(word([bytesOf(PNG, 20 * MB), bytesOf(PNG, 11 * MB), bytesOf(PNG, 5 * MB)]));
    expect([...pictures.values()].map((p) => p.bytes.byteLength / MB)).toEqual([20, 5]);
  });
});

test('a picture is known by its first bytes', () => {
  const type = (b: Buffer) => pictureType(new Uint8Array(b));
  expect(type(bytesOf(PNG))).toBe('image/png');
  expect(type(Buffer.from('GIF89a..'))).toBe('image/gif');
  expect(type(Buffer.from('RIFF1234WEBPVP8 '))).toBe('image/webp');
  expect(type(Buffer.from('RIFF1234WAVEfmt '))).toBeNull();
  expect(type(Buffer.from('<svg/>'))).toBeNull();
  expect(type(Buffer.alloc(0))).toBeNull();
});
