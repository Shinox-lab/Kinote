import { Readable } from 'node:stream';
import { z } from 'zod';
import { AppError, ExtractedDocumentSchema, type ExtractedDocument } from '@kinote/contracts';
import type { DetectedFile } from './detect.js';

export interface ExtractInput {
  /** The file: bytes in memory, or a stream (read once) straight from storage so a large file is never held whole. */
  body: Uint8Array | Readable;
  fileName: string;
  file: DetectedFile;
}

async function bytesOf(body: Uint8Array | Readable): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body;
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Uint8Array));
  return new Uint8Array(Buffer.concat(chunks));
}

export const THUMBNAIL_SIZES = [320, 640] as const;
export type ThumbnailSize = (typeof THUMBNAIL_SIZES)[number];
export type Thumbnails = Record<ThumbnailSize, Uint8Array>;

/** What small pictures are made of, by the type the server gave the file at upload. */
export const THUMBNAIL_TYPES: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

export interface ThumbnailInput {
  body: Uint8Array | Readable;
  /** One of the values of `THUMBNAIL_TYPES`. */
  type: string;
}

/** Turns a file's bytes into text with structure. Throws `AppError`s: `extractor_unavailable` (retry), `file_unreadable`, `file_read_timeout`, `file_text_too_large`. */
export interface Extractor {
  extract(input: ExtractInput): Promise<ExtractedDocument>;
  /** Small WebP pictures of a picture or a PDF's first page; null when none can be made. Throws `extractor_unavailable`. */
  thumbnails(input: ThumbnailInput): Promise<Thumbnails | null>;
}

function withCause(error: AppError, cause: unknown): AppError {
  error.cause = cause;
  return error;
}

/**
 * An `extractor_unavailable` whose cause is a fixed sentence. The cause ends up in
 * `versions.error`, which every viewer of the file can read, so it never carries a
 * network error, a response body or a validation dump; the real error goes to the
 * worker's log for operators.
 */
function unavailable(neutralCause: string, real?: unknown): AppError {
  if (real !== undefined) {
    console.warn(`[extractor] ${neutralCause}:`, real instanceof Error ? real.message : real);
  }
  return withCause(new AppError('extractor_unavailable'), new Error(neutralCause));
}

/** The extractor of a stack that has none: every call fails as unavailable, so files wait and can be retried. */
export class UnavailableExtractor implements Extractor {
  async extract(): Promise<ExtractedDocument> {
    throw new AppError('extractor_unavailable');
  }

  async thumbnails(): Promise<Thumbnails | null> {
    throw new AppError('extractor_unavailable');
  }
}

const MARKER_LINE = /^FAKE-EXTRACT(?:-(DOWN|EMPTY))?[ \t]*$/m;

/** Real WebP pictures of one colour, blue for the small size and orange for the large, so a browser test can show them. */
const FAKE_THUMBNAILS = {
  320: 'UklGRj4AAABXRUJQVlA4IDIAAADQAgCdASogABgAPxGCuVWsKKWjKAgBgCIJZQAAPaOgAP6XF/uk/U/0X/VVPX4pMYAAAA==',
  640: 'UklGRkYAAABXRUJQVlA4IDoAAACQAwCdASpAADAAPxGIvlksKSajoqgBgCIJZwB2AAA/2mMcPgzAAPuO/+G1Vlbf+RSLGJ4JhkM4QAAA',
};

/**
 * A deterministic extractor for tests and local e2e: the file's bytes carry
 * their own text. A line `FAKE-EXTRACT` (after any real file signature such as
 * `%PDF-1.7`) is followed by either JSON in the `ExtractedDocument` shape or
 * plain text (one section per form-feed page); the line `FAKE-EXTRACT-EMPTY`
 * reads as no text, `FAKE-EXTRACT-DOWN` as an extractor that is down; bytes
 * without a marker line are an unreadable file.
 */
export class FakeExtractor implements Extractor {
  async extract({ body }: ExtractInput): Promise<ExtractedDocument> {
    const text = new TextDecoder('utf-8').decode(await bytesOf(body));
    const marker = MARKER_LINE.exec(text);
    if (!marker) throw new AppError('file_unreadable');
    if (marker[1] === 'DOWN') throw new AppError('extractor_unavailable');
    if (marker[1] === 'EMPTY') return { pageCount: 0, sections: [], ocrUsed: false };
    const rest = text.slice(marker.index + marker[0].length).replace(/^\r?\n/, '');
    if (rest.trimStart().startsWith('{')) {
      try {
        return ExtractedDocumentSchema.parse(JSON.parse(rest));
      } catch (err) {
        throw withCause(new AppError('file_unreadable'), err);
      }
    }
    const pages = rest.split('\f');
    return {
      pageCount: pages.length,
      ocrUsed: false,
      sections: pages.map((page, i) => ({
        headingPath: [],
        pageFrom: i + 1,
        pageTo: i + 1,
        kind: 'text' as const,
        text: page,
      })),
    };
  }

  async thumbnails({ body }: ThumbnailInput): Promise<Thumbnails | null> {
    const marker = MARKER_LINE.exec(new TextDecoder('utf-8').decode(await bytesOf(body)));
    if (marker?.[1] === 'DOWN') throw new AppError('extractor_unavailable');
    if (!marker) return null;
    return { 320: new Uint8Array(Buffer.from(FAKE_THUMBNAILS[320], 'base64')), 640: new Uint8Array(Buffer.from(FAKE_THUMBNAILS[640], 'base64')) };
  }
}

/** Longest wait for small pictures: the service gives each 20 seconds, one at a time. */
const THUMBNAIL_WAIT_MS = 60_000;

const ThumbnailsAnswer = z.object({ '320': z.string().min(1).base64(), '640': z.string().min(1).base64() });

/** The Docling service over HTTP: `POST {url}/extract` with the bytes, the name and the type. */
export class HttpExtractor implements Extractor {
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: { url: string; timeoutMs: number; fetchImpl?: typeof fetch }) {
    this.url = opts.url.replace(/\/+$/, '');
    this.timeoutMs = opts.timeoutMs;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async post(path: string, body: Uint8Array | Readable, headers: Record<string, string>, timeoutMs: number): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.url}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', ...headers },
        // A stream goes out chunked as storage hands it over, so the worker holds a few chunks, not the file.
        body:
          body instanceof Uint8Array
            ? Buffer.from(body.buffer as ArrayBuffer, body.byteOffset, body.byteLength)
            : (Readable.toWeb(body) as ReadableStream<Uint8Array>),
        duplex: 'half',
        signal: AbortSignal.timeout(timeoutMs),
      } as RequestInit);
    } catch (err) {
      if (!(body instanceof Uint8Array)) body.destroy();
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw unavailable(timedOut ? 'the extractor did not answer in time' : 'the extractor could not be reached', err);
    }
  }

  async thumbnails({ body, type }: ThumbnailInput): Promise<Thumbnails | null> {
    const response = await this.post('thumbnails', body, { 'x-file-type': type }, Math.min(this.timeoutMs, THUMBNAIL_WAIT_MS));
    // A 500 is this file breaking the service's own code: asking again would break it again, before every other file.
    if ([413, 422, 500].includes(response.status)) return null;
    if (!response.ok) throw unavailable(`the extractor answered ${response.status}`);
    try {
      const made = ThumbnailsAnswer.parse(await response.json());
      return { 320: new Uint8Array(Buffer.from(made['320'], 'base64')), 640: new Uint8Array(Buffer.from(made['640'], 'base64')) };
    } catch (err) {
      throw unavailable('the extractor returned an unexpected answer', err);
    }
  }

  async extract({ body, fileName, file }: ExtractInput): Promise<ExtractedDocument> {
    const response = await this.post('extract', body, { 'x-file-name': encodeURIComponent(fileName), 'x-file-type': file.type }, this.timeoutMs);
    if (response.status === 422) {
      // Final either way: a file that ran out of time once would hold the extractor's only slot again on each retry.
      const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new AppError(answer?.error === 'timed_out' ? 'file_read_timeout' : 'file_unreadable');
    }
    if (response.status === 413) throw new AppError('file_text_too_large');
    if (!response.ok) {
      throw unavailable(`the extractor answered ${response.status}`);
    }
    try {
      return ExtractedDocumentSchema.parse(await response.json());
    } catch (err) {
      throw unavailable('the extractor returned an unexpected answer', err);
    }
  }
}

/** The extractor the settings ask for. */
export function createExtractor(config: {
  EXTRACTOR_MODE: 'off' | 'fake' | 'http';
  EXTRACTOR_URL?: string;
  EXTRACTOR_TIMEOUT_MS: number;
}): Extractor {
  if (config.EXTRACTOR_MODE === 'fake') return new FakeExtractor();
  if (config.EXTRACTOR_MODE === 'http' && config.EXTRACTOR_URL) {
    return new HttpExtractor({ url: config.EXTRACTOR_URL, timeoutMs: config.EXTRACTOR_TIMEOUT_MS });
  }
  return new UnavailableExtractor();
}
