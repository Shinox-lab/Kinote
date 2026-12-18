export { renderEmail, money, day, link, type EmailContent, type EmailBrand, type EmailFact, type EmailLink, type EmailParagraph, type RenderedEmail } from './render.js';
export * as emails from './en.js';
export type { Connection, LimitKind } from './en.js';
export { EMAIL_SAMPLES } from './samples.js';
export { composeMail, createSmtpMailer, MemoryMailer, trySend, type Mail, type Mailer, type MailKind, type SmtpMailerOptions } from './mailer.js';
