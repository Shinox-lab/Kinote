// Every email Kinote sends, in English: one function per email, returning content for renderEmail.
// Nothing user-facing about email is written anywhere else.
import { day, type EmailContent } from './render.js';

const ROLE_PHRASE = { admin: 'an admin', member: 'a member', viewer: 'a viewer' } as const;
export type InvitationRole = keyof typeof ROLE_PHRASE;

/** A name as one line: whatever someone typed, never breaking a sentence or subject. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export function verifyEmail(o: { email: string; url: string; forgotUrl: string }): EmailContent {
  return {
    subject: 'Confirm your email for Kinote',
    preheader: 'Open the link within a day to confirm your address and sign in.',
    eyebrow: 'Confirm your email',
    heading: 'Confirm your email',
    paragraphs: [`Open this link within a day to confirm ${o.email} and sign in to Kinote with the password you chose.`],
    button: { label: 'Confirm my email', url: o.url },
    outro: [
      `If you didn't create an account, someone else may have used your address. You can ignore this email, or take the account over by [setting your own password](${o.forgotUrl}).`,
    ],
    reason: `You're receiving this because someone created a Kinote account with ${o.email}.`,
  };
}

export function accountExists(o: { email: string; signInUrl: string; resetUrl: string }): EmailContent {
  return {
    subject: 'Someone tried to create a Kinote account with your email',
    preheader: `${o.email} already has a Kinote account. Sign in, or set a new password.`,
    eyebrow: 'Account already exists',
    heading: 'You already have a Kinote account',
    paragraphs: [
      `Someone, maybe you, tried to create a Kinote account with ${o.email}, which already has one.`,
      `Sign in, or [set a new password](${o.resetUrl}) if you've forgotten it.`,
    ],
    button: { label: 'Sign in', url: o.signInUrl },
    outro: ["If it wasn't you, you can ignore this email. Nothing has changed on your account."],
    reason: `You're receiving this because someone used ${o.email} to sign up for Kinote.`,
  };
}

export function passwordReset(o: { email: string; url: string }): EmailContent {
  return {
    subject: 'Set a new Kinote password',
    preheader: 'Open the link within an hour to set a new password.',
    eyebrow: 'Password reset',
    heading: 'Set a new password',
    paragraphs: [
      `Open this link within an hour to set a new password for ${o.email}. It works once.`,
      'Setting it signs you out everywhere else.',
    ],
    button: { label: 'Set a new password', url: o.url },
    outro: ["If you didn't ask for this, you can ignore this email. Your password stays as it is."],
    reason: `You're receiving this because someone asked to reset the password for ${o.email}.`,
  };
}

export function invitation(o: {
  inviter: string | null;
  workspaceName: string;
  role: InvitationRole;
  email: string;
  url: string;
  until: Date;
}): EmailContent {
  const who = o.inviter ? oneLine(o.inviter) : 'Someone';
  const workspace = oneLine(o.workspaceName);
  return {
    // Names stay out of the subject: they're whatever the workspace typed.
    subject: "You're invited to a Kinote workspace",
    preheader: `${who} invited you to join ${workspace} on Kinote.`,
    eyebrow: 'Invitation',
    heading: `Join ${workspace} on Kinote`,
    workspaceName: workspace,
    paragraphs: [
      `${who} invited you to join the workspace "${workspace}" on Kinote as ${ROLE_PHRASE[o.role]}.`,
      `The link works once, for ${o.email}, until ${day(o.until)} (UTC).`,
    ],
    button: { label: 'Accept the invitation', url: o.url },
    outro: ["If you weren't expecting this, you can ignore this email."],
    reason: `You're receiving this because ${who} invited ${o.email} to a Kinote workspace.`,
  };
}
