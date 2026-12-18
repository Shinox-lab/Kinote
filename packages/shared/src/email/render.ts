// Kinote's one email template (spec: docs/superpowers/specs/2026-12-17-billing-launch-design.md in Kinote-SaaS,
// "Change 3"). Every email is data rendered here to a subject, a plain-text part and an HTML part from the same
// content. The HTML follows the reference design: one 600 px column, table layout, inline styles, no images.
//
// This file is copied verbatim into Kinote-SaaS (packages/shared/src/email/render.ts). Change both together.

export interface EmailFact {
  label: string;
  value: string;
}

/** A link written by the email's own wording (never parsed out of text, so a typed name can't become one). */
export interface EmailLink {
  label: string;
  url: string;
}

/** A paragraph: plain text, or text and links in order. Plain text is always shown as written. */
export type EmailParagraph = string | (string | EmailLink)[];

export function link(label: string, url: string): EmailLink {
  return { label, url };
}

export interface EmailContent {
  /** Says what happened ("Surf studio is now on Starter"). Kept on one line. */
  subject: string;
  /** The line inbox lists show next to the subject; hidden in the email. */
  preheader: string;
  /** The small purple line above the heading ("Plan started"). */
  eyebrow: string;
  heading: string;
  /** Shown top right when the email is about one workspace. */
  workspaceName?: string;
  /** Short paragraphs; links only through `link()`. */
  paragraphs: EmailParagraph[];
  facts?: EmailFact[];
  /** The one primary button; its URL is also written out under it. */
  button?: { label: string; url: string };
  /** Paragraphs after the button; links as in `paragraphs`. */
  outro?: EmailParagraph[];
  /** Why they got it ("You're receiving this because you're a billing contact for Surf studio."). */
  reason: string;
  /** Notification emails only: their email settings. */
  settingsUrl?: string;
}

export interface EmailBrand {
  /** "Kinote by Shinox Solutions · Kuala Lumpur, Malaysia"; null leaves the line out. */
  companyLine: string | null;
  /** Where questions go; null leaves the line out. */
  supportAddress: string | null;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const ACCENT = '#7c6cf2';
const LINK = '#5b4bd6';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "MYR 82.65", "USD 1,234.00": the currency code, then the amount with two decimals. */
export function money(cents: number, currency: string): string {
  const amount = (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${currency.toUpperCase()} ${amount}`;
}

/** "17 Jan 2027", in UTC. */
export function day(d: Date): string {
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Only http(s) and mailto links become anchors; any other link is shown as its label. */
const SAFE_URL = /^(?:https?:\/\/|mailto:)/;

const parts = (p: EmailParagraph) => (typeof p === 'string' ? [p] : p);

function inlineHtml(p: EmailParagraph): string {
  return parts(p)
    .map((x) =>
      typeof x === 'string' ? escape(x) : SAFE_URL.test(x.url) ? `<a href="${escape(x.url)}" style="color:${LINK};">${escape(x.label)}</a>` : escape(x.label)
    )
    .join('');
}

const inlineText = (p: EmailParagraph) =>
  parts(p)
    .map((x) => (typeof x === 'string' ? x : SAFE_URL.test(x.url) ? `${x.label} (${x.url})` : x.label))
    .join('');

const pad = (top: number, bottom: number) => `padding:${top}px 40px ${bottom}px 40px; font-family:${FONT};`;

function factsHtml(facts: EmailFact[]): string {
  const rows = facts.map((f, i) => {
    const edge = `border-top:1px solid #ece9f0;${i === facts.length - 1 ? ' border-bottom:1px solid #ece9f0;' : ''}`;
    return (
      `<tr><td style="padding:10px 0; ${edge} color:#6b6574;" class="t-soft">${escape(f.label)}</td>` +
      `<td align="right" style="padding:10px 0; ${edge} color:#1d1a22; font-weight:600;" class="t-main">${escape(f.value)}</td></tr>`
    );
  });
  return (
    `<tr><td class="pad" style="${pad(8, 8)}">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="facts" style="border-collapse:collapse; font-size:15px; line-height:22px;">` +
    rows.join('') +
    `</table></td></tr>`
  );
}

function buttonHtml(b: { label: string; url: string }): string {
  const url = escape(b.url);
  return (
    `<tr><td class="pad" style="${pad(24, 8)}">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td align="center" bgcolor="${ACCENT}" style="border-radius:8px;">` +
    `<a href="${url}" style="display:inline-block; padding:13px 24px; font-size:16px; font-weight:600; color:#ffffff; text-decoration:none; border-radius:8px;">${escape(b.label)}</a>` +
    `</td></tr></table>` +
    `<p style="margin:12px 0 0 0; font-size:13px; line-height:20px; color:#6b6574;" class="t-soft">Or paste this link into your browser:<br>` +
    `<a href="${url}" style="color:${LINK}; word-break:break-all;">${url}</a></p>` +
    `</td></tr>`
  );
}

function footerLines(c: EmailContent, brand: EmailBrand): { html: string[]; text: string[] } {
  const html = [escape(c.reason)];
  const text = [c.reason];
  if (brand.supportAddress) {
    const a = escape(brand.supportAddress);
    html.push(`Questions? Reply to this email or write to <a href="mailto:${a}" style="color:#8a8492;">${a}</a>.`);
    text.push(`Questions? Reply to this email or write to ${brand.supportAddress}.`);
  }
  if (brand.companyLine) {
    html.push(escape(brand.companyLine));
    text.push(brand.companyLine);
  }
  if (c.settingsUrl) {
    html.push(`<a href="${escape(c.settingsUrl)}" style="color:#8a8492;">Email settings</a>`);
    text.push(`Email settings: ${c.settingsUrl}`);
  }
  return { html, text };
}

function renderHtml(c: EmailContent, subject: string, brand: EmailBrand): string {
  const para = (s: EmailParagraph) =>
    `<p style="margin:0 0 16px 0; font-size:16px; line-height:24px; color:#3b3642;" class="t-main">${inlineHtml(s)}</p>`;
  const outro = c.outro?.length
    ? `<tr><td class="pad" style="${pad(20, 0)}">` +
      c.outro.map((s, i) => `<p style="margin:0 0 ${i === c.outro!.length - 1 ? 0 : 12}px 0; font-size:15px; line-height:22px; color:#3b3642;" class="t-main">${inlineHtml(s)}</p>`).join('') +
      `</td></tr>`
    : '';
  const footer = footerLines(c, brand).html;
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escape(subject)}</title>
<style>
  @media (prefers-color-scheme: dark) {
    .bg-page { background:#141218 !important; }
    .bg-card { background:#1f1c24 !important; border-color:#2e2a35 !important; }
    .t-main  { color:#f2f0f5 !important; }
    .t-soft  { color:#b4afbd !important; }
    .facts td { border-color:#2e2a35 !important; }
  }
  @media (max-width: 620px) {
    .wrap { width:100% !important; }
    .pad  { padding-left:24px !important; padding-right:24px !important; }
  }
</style>
</head>
<body style="margin:0; padding:0; background:#f4f3f6;" class="bg-page">
<div style="display:none; max-height:0; overflow:hidden; opacity:0; mso-hide:all;">${escape(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f3f6;" class="bg-page">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="wrap" style="width:600px; max-width:600px;">
<tr><td class="pad" style="padding:0 40px 16px 40px; font-family:${FONT};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-size:20px; font-weight:700; letter-spacing:-0.2px; color:#1d1a22;" class="t-main"><span style="display:inline-block; width:10px; height:10px; border-radius:3px; background:${ACCENT}; margin-right:8px; vertical-align:middle;"></span>Kinote</td>
<td align="right" style="font-size:13px; color:#6b6574;" class="t-soft">${c.workspaceName ? escape(c.workspaceName) : ''}</td>
</tr></table>
</td></tr>
<tr><td style="background:#ffffff; border:1px solid #e6e3ea; border-radius:12px;" class="bg-card">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td style="height:4px; background:${ACCENT}; border-radius:12px 12px 0 0; font-size:0; line-height:0;">&nbsp;</td></tr>
<tr><td class="pad" style="${pad(36, 8)}">
<p style="margin:0 0 8px 0; font-size:13px; font-weight:600; letter-spacing:0.4px; text-transform:uppercase; color:${ACCENT};">${escape(c.eyebrow)}</p>
<h1 style="margin:0 0 16px 0; font-size:24px; line-height:32px; font-weight:700; color:#1d1a22;" class="t-main">${escape(c.heading)}</h1>
${c.paragraphs.map(para).join('\n')}
</td></tr>
${c.facts?.length ? factsHtml(c.facts) : ''}
${c.button ? buttonHtml(c.button) : ''}
${outro}
<tr><td style="height:36px; font-size:0; line-height:0;">&nbsp;</td></tr>
</table>
</td></tr>
<tr><td class="pad" style="padding:24px 40px 0 40px; font-family:${FONT}; font-size:12px; line-height:18px; color:#8a8492;">
${footer.map((l, i) => `<p style="margin:0 0 ${i === footer.length - 1 ? 0 : 8}px 0;">${l}</p>`).join('\n')}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
}

function renderText(c: EmailContent, brand: EmailBrand): string {
  const blocks: string[] = [c.heading, ...c.paragraphs.map(inlineText)];
  if (c.facts?.length) blocks.push(c.facts.map((f) => `${f.label}: ${f.value}`).join('\n'));
  if (c.button) blocks.push(`${c.button.label}: ${c.button.url}`);
  if (c.outro?.length) blocks.push(...c.outro.map(inlineText));
  blocks.push(['--', ...footerLines(c, brand).text].join('\n'));
  return `${blocks.join('\n\n')}\n`;
}

/** Renders one email: its one-line subject, plain-text part and HTML part. */
export function renderEmail(c: EmailContent, brand: EmailBrand): RenderedEmail {
  const subject = oneLine(c.subject);
  return { subject, text: renderText(c, brand), html: renderHtml(c, subject, brand) };
}
