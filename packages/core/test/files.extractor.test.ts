import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, ExtractedDocumentSchema } from '@kinote/contracts';
import { FakeExtractor, HttpExtractor, UnavailableExtractor, createExtractor } from '../src/files/extractor.js';
import type { DetectedFile } from '../src/files/detect.js';

const enc = (s: string) => new TextEncoder().encode(s);
const pdf: DetectedFile = { type: 'pdf', mimeType: 'application/pdf', extension: 'pdf', handling: 'extractor' };
const fixture = JSON.parse(
  readFileSync(new URL('../../contracts/fixtures/extracted-sample.json', import.meta.url), 'utf8')
);

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AppError) return err.code;
    throw err;
  }
  return 'resolved';
}

describe('FakeExtractor', () => {
  const fake = new FakeExtractor();
  const run = (text: string) => fake.extract({ body: enc(text), fileName: 'a.pdf', file: pdf });

  it('reads JSON after the marker as the extracted document', async () => {
    expect(await run(`FAKE-EXTRACT\n${JSON.stringify(fixture)}`)).toEqual(fixture);
  });

  it('reads plain text after the marker as one section per form-feed page', async () => {
    const doc = await run('FAKE-EXTRACT\nfirst page\fsecond page');
    expect(doc.pageCount).toBe(2);
    expect(doc.sections.map((s) => [s.pageFrom, s.pageTo, s.text])).toEqual([
      [1, 1, 'first page'],
      [2, 2, 'second page'],
    ]);
    ExtractedDocumentSchema.parse(doc);
  });

  it('finds the marker line after a real file signature', async () => {
    const doc = await run('%PDF-1.7\nFAKE-EXTRACT\nonly page');
    expect(doc.sections.map((s) => s.text)).toEqual(['only page']);
  });

  it('yields no sections for FAKE-EXTRACT-EMPTY', async () => {
    expect((await run('FAKE-EXTRACT-EMPTY\n')).sections).toEqual([]);
  });

  it('is unavailable for FAKE-EXTRACT-DOWN', async () => {
    expect(await codeOf(run('FAKE-EXTRACT-DOWN\n'))).toBe('extractor_unavailable');
  });

  it('cannot read bytes without the marker, or JSON that breaks the contract', async () => {
    expect(await codeOf(run('just some bytes'))).toBe('file_unreadable');
    expect(await codeOf(run('FAKE-EXTRACT\n{"sections": 3}'))).toBe('file_unreadable');
  });
});

describe('HttpExtractor', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  async function serve(
    handler: (req: IncomingMessage, body: Buffer) => { status: number; body?: string } | 'hang'
  ): Promise<{ url: string; seen: Array<{ headers: IncomingMessage['headers']; body: Buffer; url?: string; method?: string }> }> {
    const seen: Array<{ headers: IncomingMessage['headers']; body: Buffer; url?: string; method?: string }> = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        seen.push({ headers: req.headers, body, url: req.url, method: req.method });
        const answer = handler(req, body);
        if (answer === 'hang') return;
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(answer.body ?? '');
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen };
  }

  const extract = (url: string, timeoutMs = 2000) =>
    new HttpExtractor({ url, timeoutMs }).extract({ body: enc('%PDF-1.7 data'), fileName: 'Q3 report ü.pdf', file: pdf });

  it('streams a stream body to the service without loading it first', async () => {
    const { url, seen } = await serve(() => ({ status: 200, body: JSON.stringify(fixture) }));
    const chunks = Array.from({ length: 64 }, (_, i) => Buffer.alloc(64 * 1024, i));
    const body = Readable.from(chunks);
    expect(await new HttpExtractor({ url, timeoutMs: 5000 }).extract({ body, fileName: 'big.pdf', file: pdf })).toEqual(fixture);
    expect(seen[0]!.body.equals(Buffer.concat(chunks))).toBe(true);
    expect(seen[0]!.headers['transfer-encoding']).toBe('chunked');
  });

  it('the fake extractor reads a stream body too', async () => {
    const doc = await new FakeExtractor().extract({ body: Readable.from([Buffer.from('FAKE-EXTRACT\n'), Buffer.from('streamed')]), fileName: 'a.pdf', file: pdf });
    expect(doc.sections.map((s) => s.text)).toEqual(['streamed']);
  });

  it('posts the bytes with the name and type, and parses the answer', async () => {
    const { url, seen } = await serve(() => ({ status: 200, body: JSON.stringify(fixture) }));
    expect(await extract(url)).toEqual(fixture);
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.url).toBe('/extract');
    expect(seen[0]!.body.toString()).toBe('%PDF-1.7 data');
    expect(seen[0]!.headers['x-file-type']).toBe('pdf');
    expect(decodeURIComponent(String(seen[0]!.headers['x-file-name']))).toBe('Q3 report ü.pdf');
  });

  it('maps 422 to file_unreadable and 413 to file_text_too_large', async () => {
    const a = await serve(() => ({ status: 422, body: '{"error":"unreadable"}' }));
    expect(await codeOf(extract(a.url))).toBe('file_unreadable');
    await new Promise<void>((r) => server!.close(() => r()));
    const b = await serve(() => ({ status: 413, body: '{"error":"too_large"}' }));
    expect(await codeOf(extract(b.url))).toBe('file_text_too_large');
  });

  it('maps a 422 that says the file took too long to file_read_timeout', async () => {
    const { url } = await serve(() => ({ status: 422, body: '{"error":"timed_out"}' }));
    expect(await codeOf(extract(url))).toBe('file_read_timeout');
  });

  it('a 422 with any other body is still an unreadable file', async () => {
    const { url } = await serve(() => ({ status: 422, body: 'not json' }));
    expect(await codeOf(extract(url))).toBe('file_unreadable');
  });

  it('treats a 500, an answer that breaks the contract, and no listener as unavailable', async () => {
    const a = await serve(() => ({ status: 500, body: 'boom' }));
    expect(await codeOf(extract(a.url))).toBe('extractor_unavailable');
    await new Promise<void>((r) => server!.close(() => r()));
    const b = await serve(() => ({ status: 200, body: '{}' }));
    expect(await codeOf(extract(b.url))).toBe('extractor_unavailable');
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    expect(await codeOf(extract('http://127.0.0.1:9'))).toBe('extractor_unavailable');
  });

  it('attaches only fixed, neutral causes: what people may read in a failed version\'s error', async () => {
    const causeOf = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (err) {
        return ((err as AppError).cause as Error).message;
      }
      return 'resolved';
    };
    const bad = await serve(() => ({ status: 200, body: '{"sections":"x","LEAK":"secret-value"}' }));
    expect(await causeOf(extract(bad.url))).toBe('the extractor returned an unexpected answer');
    await new Promise<void>((r) => server!.close(() => r()));
    const boom = await serve(() => ({ status: 503, body: 'stack trace /srv/app.py' }));
    expect(await causeOf(extract(boom.url))).toBe('the extractor answered 503');
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    expect(await causeOf(extract('http://127.0.0.1:9'))).toBe('the extractor could not be reached');
    const slow = await serve(() => 'hang');
    expect(await causeOf(extract(slow.url, 50))).toBe('the extractor did not answer in time');
  });

  it('gives up after the timeout and keeps the cause', async () => {
    const { url } = await serve(() => 'hang');
    try {
      await extract(url, 50);
      expect.unreachable();
    } catch (err) {
      expect((err as AppError).code).toBe('extractor_unavailable');
      expect((err as AppError).cause).toBeDefined();
    }
  });
});

describe('small pictures', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });
  const answer = async (status: number, body = '') => {
    const seen: Array<{ url?: string; type: unknown; body: Buffer }> = [];
    server?.close();
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({ url: req.url, type: req.headers['x-file-type'], body: Buffer.concat(chunks) });
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(body);
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const http = new HttpExtractor({ url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, timeoutMs: 5000 });
    return { seen, made: http.thumbnails({ body: enc('bytes'), type: 'png' }) };
  };
  const b64 = (s: string) => Buffer.from(s).toString('base64');

  it('come from the service, both sizes', async () => {
    const { made, seen } = await answer(200, JSON.stringify({ '320': b64('small'), '640': b64('big') }));
    const got = await made;
    expect(Buffer.from(got![320]).toString()).toBe('small');
    expect(Buffer.from(got![640]).toString()).toBe('big');
    expect(seen).toEqual([{ url: '/thumbnails', type: 'png', body: Buffer.from('bytes') }]);
  });

  it('are none when the service can make none of this file, whatever went wrong inside it', async () => {
    for (const status of [422, 413, 500]) expect(await (await answer(status, '{"error":"none"}')).made).toBeNull();
  });

  it('wait when the service is away, older than they are, or answers nonsense', async () => {
    for (const status of [404, 502, 503]) expect(await codeOf((await answer(status)).made)).toBe('extractor_unavailable');
    expect(await codeOf((await answer(200, '{"320":"x"}')).made)).toBe('extractor_unavailable');
    expect(await codeOf(new HttpExtractor({ url: 'http://127.0.0.1:9', timeoutMs: 500 }).thumbnails({ body: enc('x'), type: 'png' }))).toBe('extractor_unavailable');
    expect(await codeOf(new UnavailableExtractor().thumbnails())).toBe('extractor_unavailable');
  });

  it('the fake makes real ones of a file that carries its marker', async () => {
    const fake = new FakeExtractor();
    const got = await fake.thumbnails({ body: enc('x\nFAKE-EXTRACT-EMPTY\n'), type: 'png' });
    expect(Buffer.from(got![320].subarray(8, 12)).toString()).toBe('WEBP');
    expect(await fake.thumbnails({ body: enc('nothing'), type: 'png' })).toBeNull();
    expect(await codeOf(fake.thumbnails({ body: enc('FAKE-EXTRACT-DOWN'), type: 'png' }))).toBe('extractor_unavailable');
  });
});

describe('createExtractor', () => {
  const input = { body: enc('x'), fileName: 'a.pdf', file: pdf };

  it('is unavailable when off', async () => {
    const extractor = createExtractor({ EXTRACTOR_MODE: 'off', EXTRACTOR_TIMEOUT_MS: 1000 });
    expect(extractor).toBeInstanceOf(UnavailableExtractor);
    expect(await codeOf(extractor.extract(input))).toBe('extractor_unavailable');
  });

  it('builds the fake and the HTTP client', () => {
    expect(createExtractor({ EXTRACTOR_MODE: 'fake', EXTRACTOR_TIMEOUT_MS: 1000 })).toBeInstanceOf(FakeExtractor);
    expect(
      createExtractor({ EXTRACTOR_MODE: 'http', EXTRACTOR_URL: 'http://x:1', EXTRACTOR_TIMEOUT_MS: 1000 })
    ).toBeInstanceOf(HttpExtractor);
  });
});

describe('html and code text', () => {
  it('reads only the visible text of html', async () => {
    const { readTextNative } = await import('../src/files/textNative.js');
    const html = '<html><head><style>p{}</style><script>alert(1)</script></head><body><h1>Title</h1><p>A &amp; B</p><!-- x --></body></html>';
    const doc = readTextNative('html', new TextEncoder().encode(html));
    expect(doc.sections).toHaveLength(1);
    expect(doc.sections[0]!.text).toBe('Title\n\nA & B');
  });

  it('keeps json, yaml and code verbatim', async () => {
    const { readTextNative } = await import('../src/files/textNative.js');
    const doc = readTextNative('yaml', new TextEncoder().encode('name: kinote\nitems:\n  - a\n'));
    expect(doc.sections[0]!.text).toBe('name: kinote\nitems:\n  - a');
  });
});
