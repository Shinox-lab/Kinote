import type { PictureFile } from '../lib/useObjectUrls.js';
import { MOST_PICTURES, MOST_PICTURE_BYTES } from '../lib/viewers.js';


const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/** What a picture is, by its own first bytes (the document's word for it is only a claim); null for one browsers don't show. */
export function pictureType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0x89 && ascii(bytes, 1, 8) === 'PNG\r\n\x1a\n') return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Word's text and structure as markup that is not yet safe (only `Html` shows it, cleaned), and its pictures beside it,
 * each under the name the markup calls it by: inside, as base64, a few megabytes of photos would push the markup past
 * the size limit. A picture that is another kind, too much, or only an address somewhere else has no name there.
 */
export async function docxToHtml(
  bytes: ArrayBuffer,
  // The browser build of mammoth reads an ArrayBuffer; the Node build (tests) wants a Buffer.
  input: { arrayBuffer: ArrayBuffer } | { buffer: Buffer } = { arrayBuffer: bytes }
): Promise<{ html: string; pictures: ReadonlyMap<string, PictureFile> }> {
  const m = await import('mammoth');
  const lib = (m as unknown as { default?: typeof m }).default ?? m;
  const pictures = new Map<string, PictureFile>();
  let total = 0;
  // One after another, so what is unpacked at a time stays small.
  let before: Promise<unknown> = Promise.resolve();
  const convertImage = lib.images.imgElement((image) => {
    const mine = before.then(async () => {
      if (pictures.size >= MOST_PICTURES) return { src: '' };
      const data = await image.readAsArrayBuffer().catch(() => null);
      const type = data && pictureType(new Uint8Array(data));
      if (!type || total + data.byteLength > MOST_PICTURE_BYTES) return { src: '' };
      total += data.byteLength;
      const src = `picture:${pictures.size}`;
      pictures.set(src, { bytes: data, type });
      return { src };
    });
    before = mine;
    return mine;
  });
  const { value: html } = await lib.convertToHtml(input, { ignoreEmptyParagraphs: true, convertImage });
  return { html, pictures };
}
