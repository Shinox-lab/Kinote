import { UploadFileResponseSchema, type UploadFileResponse } from '@kinote/contracts';
import { ApiError, NETWORK_ERROR, apiUrl, refusal, sessionHeaders } from './api.js';

/** The server is too busy, or this person has sent a lot: try again after this long. */
export class WaitError extends Error {
  constructor(readonly ms: number) {
    super('rate_limited');
  }
}

/** How long a `retry-after` header asks to wait; five seconds when it says nothing sensible. */
export function waitOf(retryAfter: string | null): number {
  const seconds = Number(retryAfter);
  return retryAfter !== null && Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 120) * 1000 : 5_000;
}

/**
 * Posts a file, saying how many bytes have gone. `fetch` cannot say that, so this is an XMLHttpRequest. Aborting `signal`
 * stops the transfer and rejects with an AbortError.
 */
export function sendFile(path: string, form: FormData, o: { signal: AbortSignal; onProgress: (sent: number) => void }): Promise<UploadFileResponse> {
  return new Promise((resolve, reject) => {
    const stopped = () => reject(new DOMException('Cancelled', 'AbortError'));
    if (o.signal.aborted) return stopped();
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl(path));
    for (const [name, value] of Object.entries(sessionHeaders())) xhr.setRequestHeader(name, value);
    // The count includes the form around the file; the queue caps it at the file's size.
    xhr.upload.onprogress = (e) => o.onProgress(e.loaded);
    xhr.onerror = () => reject(new ApiError(NETWORK_ERROR));
    xhr.onabort = stopped;
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not from the API (a proxy's page): the status alone says what happened.
      }
      if (xhr.status === 429) return reject(new WaitError(waitOf(xhr.getResponseHeader('retry-after'))));
      if ([502, 503, 504].includes(xhr.status) && body === null) return reject(new ApiError(NETWORK_ERROR, xhr.status));
      if (xhr.status < 200 || xhr.status >= 300) return reject(refusal(xhr.status, body));
      const parsed = UploadFileResponseSchema.safeParse(body);
      if (parsed.success) resolve(parsed.data);
      else reject(new Error(`Unexpected reply from ${path}`));
    };
    o.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}
