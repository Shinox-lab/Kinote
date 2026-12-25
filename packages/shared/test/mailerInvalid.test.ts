import { expect, test, vi } from 'vitest';
import { MemoryMailer, trySend, type Mail } from '../src/email/mailer.js';

test('mail to an address that cannot exist (.invalid) is skipped without an attempt or a log line', async () => {
  const mailer = new MemoryMailer();
  const log = { error: vi.fn() };
  const mail: Mail = { to: 'partner-shinox@partners.invalid', kind: 'account', subject: 'Hello', text: 'Text', html: '<p>Text</p>' };
  expect(await trySend(mailer, mail, log)).toBe(false);
  expect(mailer.sent).toHaveLength(0);
  expect(log.error).not.toHaveBeenCalled();
  expect(await trySend(mailer, { ...mail, to: 'owner@example.test' }, log)).toBe(true);
});
