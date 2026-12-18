// The mailer lives in @kinote/shared so the worker sends with the same one; the api's imports stay here.
export { composeMail, createSmtpMailer, MemoryMailer, trySend, type Mail, type Mailer, type MailKind, type SmtpMailerOptions } from '@kinote/shared';
