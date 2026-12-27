import type { FileType } from '@kinote/contracts';

/** How a file's text is read: by the worker itself, by the extractor service, or not at all. */
export type FileHandling = 'text' | 'extractor' | 'stored';

export interface DetectedFile {
  type: FileType;
  /** Chosen by the server from the bytes; a claimed MIME type is never used. */
  mimeType: string;
  /** Canonical extension without the dot (`jpg` becomes `jpeg`, `markdown` becomes `md`). */
  extension: string;
  handling: FileHandling;
}

export type DetectResult = { ok: true; file: DetectedFile } | { ok: false; reason: 'empty' | 'unsupported' };

/**
 * What detection reads from a file: its first {@link DETECT_HEAD_BYTES} bytes,
 * and, only for zip-based formats, the entry names of its zip directory. So a
 * file waiting on disk is never read whole to be recognised.
 */
export interface DetectInput {
  sizeBytes: number;
  head: Uint8Array;
  zipEntries: () => string[] | null;
}

/** How many leading bytes detection looks at (the text checks scan 8 KiB). */
export const DETECT_HEAD_BYTES = 8192;

type Check = (head: Uint8Array, file: DetectInput) => boolean;

const startsWith = (bytes: Uint8Array, prefix: number[], at = 0) =>
  bytes.length >= at + prefix.length && prefix.every((b, i) => bytes[at + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const hasAscii = (bytes: Uint8Array, s: string, at: number) => startsWith(bytes, ascii(s), at);

const noNul: Check = (b) => !b.subarray(0, 8192).includes(0);
const ftyp: Check = (b) => hasAscii(b, 'ftyp', 4);

function includesAscii(bytes: Uint8Array, s: string, limit: number): boolean {
  const end = Math.min(bytes.length, limit) - s.length;
  const needle = ascii(s);
  outer: for (let i = 0; i <= end; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const zipHas =
  (entry: string): Check =>
  (_head, file) =>
    file.zipEntries()?.includes(entry) ?? false;

interface Rule {
  type: FileType;
  mimeType: string;
  extension: string;
  handling: FileHandling;
  check: Check;
}

const OOXML = 'application/vnd.openxmlformats-officedocument';
const rule = (
  type: FileType,
  extension: string,
  mimeType: string,
  handling: FileHandling,
  check: Check
): Rule => ({ type, extension, mimeType, handling, check });

/** The one table of what may be uploaded, keyed by the (lower-case) extension of the file name. */
const RULES: Record<string, Rule> = {
  pdf: rule('pdf', 'pdf', 'application/pdf', 'extractor', (b) => includesAscii(b, '%PDF-', 1024)),
  docx: rule('docx', 'docx', `${OOXML}.wordprocessingml.document`, 'extractor', zipHas('word/document.xml')),
  xlsx: rule('xlsx', 'xlsx', `${OOXML}.spreadsheetml.sheet`, 'extractor', zipHas('xl/workbook.xml')),
  pptx: rule('pptx', 'pptx', `${OOXML}.presentationml.presentation`, 'extractor', zipHas('ppt/presentation.xml')),
  csv: rule('csv', 'csv', 'text/csv', 'text', noNul),
  txt: rule('txt', 'txt', 'text/plain', 'text', noNul),
  md: rule('md', 'md', 'text/markdown', 'text', noNul),
  markdown: rule('md', 'md', 'text/markdown', 'text', noNul),
  json: rule('json', 'json', 'application/json', 'text', noNul),
  yaml: rule('yaml', 'yaml', 'text/yaml', 'text', noNul),
  yml: rule('yaml', 'yaml', 'text/yaml', 'text', noNul),
  html: rule('html', 'html', 'text/html', 'text', noNul),
  htm: rule('html', 'html', 'text/html', 'text', noNul),
  js: rule('code', 'js', 'text/plain', 'text', noNul),
  mjs: rule('code', 'mjs', 'text/plain', 'text', noNul),
  cjs: rule('code', 'cjs', 'text/plain', 'text', noNul),
  ts: rule('code', 'ts', 'text/plain', 'text', noNul),
  jsx: rule('code', 'jsx', 'text/plain', 'text', noNul),
  tsx: rule('code', 'tsx', 'text/plain', 'text', noNul),
  py: rule('code', 'py', 'text/plain', 'text', noNul),
  rb: rule('code', 'rb', 'text/plain', 'text', noNul),
  go: rule('code', 'go', 'text/plain', 'text', noNul),
  rs: rule('code', 'rs', 'text/plain', 'text', noNul),
  java: rule('code', 'java', 'text/plain', 'text', noNul),
  kt: rule('code', 'kt', 'text/plain', 'text', noNul),
  swift: rule('code', 'swift', 'text/plain', 'text', noNul),
  c: rule('code', 'c', 'text/plain', 'text', noNul),
  h: rule('code', 'h', 'text/plain', 'text', noNul),
  cpp: rule('code', 'cpp', 'text/plain', 'text', noNul),
  hpp: rule('code', 'hpp', 'text/plain', 'text', noNul),
  cs: rule('code', 'cs', 'text/plain', 'text', noNul),
  php: rule('code', 'php', 'text/plain', 'text', noNul),
  sh: rule('code', 'sh', 'text/plain', 'text', noNul),
  sql: rule('code', 'sql', 'text/plain', 'text', noNul),
  css: rule('code', 'css', 'text/plain', 'text', noNul),
  scss: rule('code', 'scss', 'text/plain', 'text', noNul),
  toml: rule('code', 'toml', 'text/plain', 'text', noNul),
  ini: rule('code', 'ini', 'text/plain', 'text', noNul),
  log: rule('txt', 'log', 'text/plain', 'text', noNul),
  flac: rule('audio', 'flac', 'audio/flac', 'stored', (b) => hasAscii(b, 'fLaC', 0)),
  aac: rule('audio', 'aac', 'audio/aac', 'stored', (b) => b[0] === 0xff && ((b[1] ?? 0) & 0xf6) === 0xf0),
  mkv: rule('video', 'mkv', 'video/x-matroska', 'stored', (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])),
  m4v: rule('video', 'm4v', 'video/mp4', 'stored', ftyp),
  avi: rule('video', 'avi', 'video/x-msvideo', 'stored', (b) => hasAscii(b, 'RIFF', 0) && hasAscii(b, 'AVI ', 8)),
  png: rule('png', 'png', 'image/png', 'extractor', (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: rule('jpeg', 'jpeg', 'image/jpeg', 'extractor', (b) => startsWith(b, [0xff, 0xd8, 0xff])),
  jpeg: rule('jpeg', 'jpeg', 'image/jpeg', 'extractor', (b) => startsWith(b, [0xff, 0xd8, 0xff])),
  gif: rule('gif', 'gif', 'image/gif', 'extractor', (b) => hasAscii(b, 'GIF87a', 0) || hasAscii(b, 'GIF89a', 0)),
  webp: rule('webp', 'webp', 'image/webp', 'extractor', (b) => hasAscii(b, 'RIFF', 0) && hasAscii(b, 'WEBP', 8)),
  mp3: rule('audio', 'mp3', 'audio/mpeg', 'stored', (b) => hasAscii(b, 'ID3', 0) || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0)),
  wav: rule('audio', 'wav', 'audio/wav', 'stored', (b) => hasAscii(b, 'RIFF', 0) && hasAscii(b, 'WAVE', 8)),
  m4a: rule('audio', 'm4a', 'audio/mp4', 'stored', ftyp),
  ogg: rule('audio', 'ogg', 'audio/ogg', 'stored', (b) => hasAscii(b, 'OggS', 0)),
  mp4: rule('video', 'mp4', 'video/mp4', 'stored', ftyp),
  mov: rule('video', 'mov', 'video/quicktime', 'stored', ftyp),
  webm: rule('video', 'webm', 'video/webm', 'stored', (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])),
};

function markupHead(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.replace(/^(ï»¿|﻿)/, '').trimStart().toLowerCase();
}

/** SVG: refused whatever the file is called. */
function looksLikeSvg(bytes: Uint8Array): boolean {
  const head = markupHead(bytes);
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'));
}

/** HTML a browser could run: refused unless the file is declared HTML (then it is stored and served as plain text). */
function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = markupHead(bytes);
  return head.startsWith('<html') || head.startsWith('<!doctype html');
}

/**
 * Decides what an upload is from its bytes. The file name's extension must
 * agree with the bytes; SVG and XML are refused by name and by content, and HTML
 * content is refused under any name but .html/.htm.
 */
export function detectFileType(fileName: string, bytes: Uint8Array): DetectResult {
  return detectFileTypeOf(fileName, {
    sizeBytes: bytes.length,
    head: bytes.subarray(0, DETECT_HEAD_BYTES),
    zipEntries: () => listZipEntries(bytes),
  });
}

/** {@link detectFileType} from a file's head and zip directory instead of all its bytes. */
export function detectFileTypeOf(fileName: string, input: DetectInput): DetectResult {
  if (input.sizeBytes === 0) return { ok: false, reason: 'empty' };
  const bytes = input.head;
  const dot = fileName.lastIndexOf('.');
  const extension = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
  const found = RULES[extension];
  if (!found || looksLikeSvg(bytes) || (found.type !== 'html' && looksLikeHtml(bytes)) || !found.check(bytes, input)) return { ok: false, reason: 'unsupported' };
  const { check: _check, ...file } = found;
  return { ok: true, file };
}

/**
 * {@link detectFileTypeOf} for what a person puts in Kinote themselves: a file of no known type, or whose bytes do not
 * match its name, is kept as `other`. Its type is plain bytes, so it is only ever downloaded and no browser runs it.
 */
export function detectAnyFile(fileName: string, input: DetectInput): DetectResult {
  const known = detectFileTypeOf(fileName, input);
  if (known.ok || known.reason === 'empty') return known;
  const extension = /\.([a-z0-9]{1,12})$/i.exec(fileName)?.[1]?.toLowerCase() ?? '';
  return { ok: true, file: { type: 'other', mimeType: 'application/octet-stream', extension, handling: 'stored' } };
}

const ZIP_END = 0x06054b50;
const ZIP_ENTRY = 0x02014b50;
const MAX_ZIP_ENTRIES = 10_000;

/**
 * The entry names of a zip, read from its central directory only (nothing is
 * inflated, so a zip bomb costs nothing here). Null when the bytes are not a
 * well-formed zip, use zip64, or hold more than 10 000 entries.
 */
export function listZipEntries(bytes: Uint8Array): string[] | null {
  return listZipEntriesFrom((offset, length) => bytes.subarray(offset, offset + length), bytes.length);
}

/**
 * {@link listZipEntries} for a zip of `size` bytes read piecewise through
 * `read(offset, length)` (say, from a file on disk): it reads the last 64 KiB
 * and the central directory, never the whole zip.
 */
export function listZipEntriesFrom(read: (offset: number, length: number) => Uint8Array, size: number): string[] | null {
  if (size < 22) return null;
  const tailStart = Math.max(0, size - 22 - 65_535);
  const dir = zipDirectoryIn(read(tailStart, size - tailStart), size);
  return dir && zipNames(read(dir.start, dir.length), dir.total);
}

/** {@link listZipEntriesFrom} for a zip read through an async `read`, say ranged requests to object storage. */
export async function listZipEntriesAsync(
  read: (offset: number, length: number) => Promise<Uint8Array>,
  size: number
): Promise<string[] | null> {
  if (size < 22) return null;
  const tailStart = Math.max(0, size - 22 - 65_535);
  const dir = zipDirectoryIn(await read(tailStart, size - tailStart), size);
  return dir && zipNames(await read(dir.start, dir.length), dir.total);
}

/** Where the central directory sits, from the zip's last 64 KiB; null when it is not a zip this reads. */
function zipDirectoryIn(tail: Uint8Array, size: number): { start: number; length: number; total: number } | null {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === ZIP_END) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const total = view.getUint16(end + 10, true);
  const length = view.getUint32(end + 12, true);
  const start = view.getUint32(end + 16, true);
  if (total === 0xffff || length === 0xffffffff || start === 0xffffffff || total > MAX_ZIP_ENTRIES) return null;
  if (start + length > size) return null;
  return { start, length, total };
}

function zipNames(dir: Uint8Array, total: number): string[] | null {
  const view = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const names: string[] = [];
  const decoder = new TextDecoder('utf-8');
  let at = 0;
  for (let n = 0; n < total; n++) {
    if (at + 46 > dir.length || view.getUint32(at, true) !== ZIP_ENTRY) return null;
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    if (at + 46 + nameLength > dir.length) return null;
    names.push(decoder.decode(dir.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

const MAX_NAME_LENGTH = 200;

/**
 * A file name safe to store and show: whitespace runs become one space,
 * control characters go, path separators become `_`, at most 200 characters
 * (the extension is kept), `file` when nothing is left.
 */
export function cleanFileName(raw: string): string {
  const cleaned = raw
    .replace(/\s+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .trim();
  if (cleaned === '') return 'file';
  const chars = [...cleaned];
  if (chars.length <= MAX_NAME_LENGTH) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 && cleaned.length - dot <= 12 ? [...cleaned.slice(dot)] : [];
  return [...chars.slice(0, MAX_NAME_LENGTH - ext.length), ...ext].join('');
}
