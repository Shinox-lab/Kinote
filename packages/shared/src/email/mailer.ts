import nodemailer from 'nodemailer';
import { renderEmail, type EmailBrand, type EmailContent } from './render.js';

/** Which sender an email goes out as. Kinote sends only account and product mail. */
export type MailKind = 'account' | 'billing';

/** One email, with its plain-text and HTML parts rendered from the same content. */
export interface Mail {
  to: string;
  kind: MailKind;
  subject: string;
  text: string;
  html: string;
  headers?: Record<string, string>;
}

/**
 * Sends Kinote's emails (the api's and the worker's). Without one (no SMTP_URL) none are sent, and the
 * features that need email (verification, password reset by email) are off.
 */
export interface Mailer {
  /** The console's public address, for links in emails (no trailing slash). */
  readonly publicUrl: string;
  /** The footer's company line and support address. */
  readonly brand: EmailBrand;
  send(mail: Mail): Promise<void>;
}

/** Renders `content` into a Mail to `to` with the mailer's footer. */
export function composeMail(mailer: Mailer, to: string, content: EmailContent, kind: MailKind = 'account'): Mail {
  return { to, kind, ...renderEmail(content, mailer.brand) };
}

/**
 * Sends a mail and says whether it went. A failure is logged, never thrown,
 * so an answer never depends on the mail server. An address ending in .invalid
 * can never exist (RFC 2606; a partner's service user has one), so it is skipped.
 */
export async function trySend(
  mailer: Mailer,
  mail: Mail,
  log: { error: (obj: object, msg: string) => void }
): Promise<boolean> {
  if (mail.to.trim().toLowerCase().endsWith('.invalid')) return false;
  try {
    await mailer.send(mail);
    return true;
  } catch (err) {
    log.error({ err }, 'sending mail failed');
    return false;
  }
}

export interface SmtpMailerOptions {
  smtpUrl: string;
  from: string;
  publicUrl: string;
  replyTo?: string;
  brand?: EmailBrand;
  /** How long connecting, the server's greeting and each reply may take (default 10 s; nodemailer's is minutes). */
  timeoutMs?: number;
}

/** Emails are sent inside requests: a mail server that hangs fails within this, not after nodemailer's 2 minutes. */
const SMTP_TIMEOUT_MS = 10_000;

/** A Mailer on an SMTP server (SMTP_URL, MAIL_FROM, PUBLIC_URL; MAIL_REPLY_TO and the footer optional). */
export function createSmtpMailer(o: SmtpMailerOptions): Mailer {
  const timeout = o.timeoutMs ?? SMTP_TIMEOUT_MS;
  const transport = nodemailer.createTransport({ url: o.smtpUrl, connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: timeout });
  return {
    publicUrl: o.publicUrl.replace(/\/+$/, ''),
    brand: o.brand ?? { companyLine: null, supportAddress: null },
    async send(mail) {
      await transport.sendMail({
        from: o.from,
        ...(o.replyTo ? { replyTo: o.replyTo } : {}),
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        ...(mail.headers ? { headers: mail.headers } : {}),
      });
    },
  };
}

/** A Mailer that keeps what it would have sent (tests). */
export class MemoryMailer implements Mailer {
  readonly sent: Mail[] = [];
  readonly brand: EmailBrand = { companyLine: null, supportAddress: 'support@wiki.example' };
  constructor(readonly publicUrl = 'https://wiki.example') {}
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
  }
  /** The link carrying a one-time token in the last email to `to` (else its first link). */
  lastLink(to: string): string | null {
    const mail = [...this.sent].reverse().find((m) => m.to === to);
    const links = mail?.text.match(/https?:\/\/[^\s)]+/g) ?? [];
    return links.find((l) => l.includes('/lwe_')) ?? links[0] ?? null;
  }
}
