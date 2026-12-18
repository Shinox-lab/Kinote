import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createSmtpMailer } from '../src/email/mailer.js';

let server: Server | null = null;
const sockets: Socket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

/** An SMTP server that accepts the connection and never says anything. */
async function silentServer(): Promise<number> {
  server = createServer((s) => sockets.push(s));
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return (server.address() as { port: number }).port;
}

describe('createSmtpMailer', () => {
  it('gives up on a mail server that hangs instead of holding the request for minutes', async () => {
    const port = await silentServer();
    const mailer = createSmtpMailer({ smtpUrl: `smtp://127.0.0.1:${port}`, from: 'Kinote <hello@x.test>', publicUrl: 'https://k.test', timeoutMs: 300 });
    const started = Date.now();
    await expect(mailer.send({ to: 'a@x.test', kind: 'account', subject: 's', text: 't', html: '<p>t</p>' })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(8000);
  }, 20_000);
});
