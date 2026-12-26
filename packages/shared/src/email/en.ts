// Every email Kinote sends, in English: one function per email, returning content for renderEmail.
// Nothing user-facing about email is written anywhere else.
import { day, link, type EmailContent } from './render.js';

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
      ["If you didn't create an account, someone else may have used your address. You can ignore this email, or take the account over by ", link('setting your own password', o.forgotUrl), '.'],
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
      ['Sign in, or ', link('set a new password', o.resetUrl), " if you've forgotten it."],
    ],
    button: { label: 'Sign in', url: o.signInUrl },
    outro: ["If it wasn't you, you can ignore this email. Nothing has changed on your account."],
    reason: `You're receiving this because someone used ${o.email} to sign up for Kinote.`,
  };
}

/** To the address someone a partner let in gave for a login of their own. */
export function ownLogin(o: { email: string; workspaceName: string; url: string }): EmailContent {
  const workspace = oneLine(o.workspaceName);
  return {
    subject: 'Confirm your Kinote login',
    preheader: 'Open the link within a day and enter the password you chose.',
    eyebrow: 'Your own login',
    heading: 'Confirm your login',
    workspaceName: workspace,
    paragraphs: [
      `Open this link within a day to confirm ${o.email}, and enter the password you chose. It works once.`,
      `After that you can sign in to ${workspace} on Kinote directly. Opening it from your dashboard goes on working.`,
    ],
    button: { label: 'Confirm my login', url: o.url },
    outro: ["If you didn't ask for this, you can ignore this email. The link does nothing without the password."],
    reason: `You're receiving this because someone gave ${o.email} for a Kinote login.`,
  };
}

/** The same, when the address already has an account. */
export function ownLoginTaken(o: { email: string; signInUrl: string }): EmailContent {
  return {
    subject: 'This email already has a Kinote account',
    preheader: 'Choose another address for the new login.',
    eyebrow: 'Address already used',
    heading: 'This email already has a Kinote account',
    paragraphs: [
      `Someone, maybe you, gave ${o.email} for a new Kinote login. It already has an account, and one address can have only one.`,
      'To set up the new login, open Kinote from your dashboard again and give another address.',
    ],
    button: { label: 'Sign in to the account you have', url: o.signInUrl },
    outro: ["If it wasn't you, you can ignore this email. Nothing has changed on your account."],
    reason: `You're receiving this because someone gave ${o.email} for a Kinote login.`,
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

export function welcome(o: { name: string; email: string; startUrl: string; hasWorkspace: boolean }): EmailContent {
  return {
    subject: 'Welcome to Kinote',
    preheader: 'Three things to try first: capture a page, ask a question, invite your team.',
    eyebrow: 'Welcome',
    heading: `Welcome to Kinote, ${oneLine(o.name)}`,
    paragraphs: [
      'Your email is confirmed and your account is ready. Three things to try first:',
      'Capture a page: paste notes, a link or a file, and Kinote files it in the right place.',
      'Ask a question: Ask answers from your pages and shows where each answer came from.',
      'Invite your team: everyone works from the same pages, with the access you give them.',
    ],
    button: o.hasWorkspace ? { label: 'Open Kinote', url: o.startUrl } : { label: 'Create your workspace', url: o.startUrl },
    reason: `You're receiving this because you confirmed ${o.email} for a Kinote account.`,
  };
}

export function passwordChanged(o: { email: string; when: Date; resetUrl: string }): EmailContent {
  return {
    subject: 'Your Kinote password was changed',
    preheader: "If this wasn't you, reset your password now.",
    eyebrow: 'Security',
    heading: 'Your password was changed',
    paragraphs: [
      `The password for ${o.email} was changed on ${day(o.when)}. Every other session was signed out.`,
      "If this wasn't you, reset your password now: the link below sends a new one to this address.",
    ],
    facts: [
      { label: 'Account', value: o.email },
      { label: 'Changed', value: `${day(o.when)}, ${o.when.toISOString().slice(11, 16)} UTC` },
    ],
    button: { label: 'Reset my password', url: o.resetUrl },
    reason: `You're receiving this because the password for ${o.email} was changed.`,
  };
}

/** Something that can act on a workspace with someone's account. */
export type Connection =
  | { kind: 'agent-token'; agentName: string }
  | { kind: 'source'; sourceName: string }
  | { kind: 'app'; clientName: string };

function connectionPhrases(c: Connection, workspace: string): { added: string; sentence: string } {
  switch (c.kind) {
    case 'agent-token': {
      const added = `an agent token for ${oneLine(c.agentName)}`;
      return { added, sentence: `You issued ${added} in ${workspace}.` };
    }
    case 'source': {
      const added = `a source called ${oneLine(c.sourceName)}`;
      return { added, sentence: `You added ${added} to ${workspace}.` };
    }
    case 'app': {
      const app = oneLine(c.clientName);
      return { added: `${app} (an app)`, sentence: `${app} signed in with your account and can now reach ${workspace}.` };
    }
  }
}

export function newConnection(o: {
  email: string;
  connection: Connection;
  workspaceName: string;
  when: Date;
  manageUrl: string;
  resetUrl: string;
}): EmailContent {
  const workspace = oneLine(o.workspaceName);
  const { added, sentence } = connectionPhrases(o.connection, workspace);
  return {
    subject: 'New connection to your Kinote account',
    preheader: sentence,
    eyebrow: 'Security',
    heading: 'A new connection was added',
    workspaceName: workspace,
    paragraphs: [sentence, ["If this wasn't you, revoke it on the page below, then ", link('reset your password', o.resetUrl), '.']],
    facts: [
      { label: 'Added', value: added },
      { label: 'Workspace', value: workspace },
      { label: 'When', value: `${day(o.when)}, ${o.when.toISOString().slice(11, 16)} UTC` },
    ],
    button: { label: 'Review connections', url: o.manageUrl },
    reason: `You're receiving this because a connection was added to ${workspace} with ${o.email}.`,
  };
}

export function workspaceDeleted(o: { workspaceName: string; byName: string; when: Date; email: string }): EmailContent {
  const workspace = oneLine(o.workspaceName);
  const by = oneLine(o.byName);
  return {
    // The one subject with a name in it: it says which workspace went. oneLine keeps it on one line.
    subject: `${workspace} was deleted`,
    preheader: `${by} deleted the workspace ${workspace} on ${day(o.when)}.`,
    eyebrow: 'Workspace deleted',
    heading: `${workspace} was deleted`,
    workspaceName: workspace,
    paragraphs: [
      `${by}, an owner of ${workspace}, deleted the workspace on ${day(o.when)}. Its pages are no longer available to anyone.`,
      'There is nothing you need to do.',
    ],
    reason: `You're receiving this because you were a member of ${workspace}.`,
  };
}

export function exportReady(o: { workspaceName: string; email: string; url: string; days: number }): EmailContent {
  const workspace = oneLine(o.workspaceName);
  return {
    subject: `Your export of ${workspace} is ready`,
    preheader: `Download it from workspace settings within ${o.days} days.`,
    eyebrow: 'Export ready',
    heading: 'Your export is ready',
    workspaceName: workspace,
    paragraphs: [
      `The export of ${workspace} you started has finished: every space's pages, files and drawings in one zip, with your own Inbox.`,
      `Download it from workspace settings within ${o.days} days. After that it is deleted, and you can start a new one.`,
    ],
    button: { label: 'Open workspace settings', url: o.url },
    reason: `You're receiving this because you started an export of ${workspace} with ${o.email}.`,
  };
}

export type LimitKind = 'credits_nearing' | 'credits_reached' | 'indexing_reached' | 'storage_nearing' | 'storage_reached' | 'seats_reached';

const count = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** "850 bytes", "12.5 MB", "10 GB" (powers of 1024, as the app shows storage). */
export function bytes(n: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : count(Math.round(v * 10) / 10)} ${units[i]}`;
}

/**
 * Nearing a limit, or reached one. `used` and `limit` are AI or index credits, bytes, or seats by kind; `resetsOn`
 * is the next period's start (credits and indexing only: storage and seats don't reset).
 */
export function limitNotice(o: {
  kind: LimitKind;
  workspaceName: string;
  used: number;
  limit: number;
  resetsOn: Date;
  upgradeUrl: string;
}): EmailContent {
  const ws = oneLine(o.workspaceName);
  const resets = day(o.resetsOn);
  const credits = (n: number) => `${count(n)} AI credits`;
  const index = (n: number) => `${count(n)} indexing credits`;
  const seats = (n: number) => `${count(n)} ${n === 1 ? 'seat' : 'seats'}`;
  const copy: Record<LimitKind, { subject: string; eyebrow: string; paragraphs: string[]; unit: (n: number) => string; resets: boolean }> = {
    credits_nearing: {
      subject: `${ws} is close to its AI credit limit`,
      eyebrow: 'Nearing a limit',
      paragraphs: [
        `${ws} has used this month's AI credits. Ask and Capture keep working for a little longer, then pause until ${resets}.`,
        'Upgrade the plan or add credits to keep going without a pause.',
      ],
      unit: credits,
      resets: true,
    },
    credits_reached: {
      subject: `${ws} has used its AI credits for this month`,
      eyebrow: 'Limit reached',
      paragraphs: [
        `Ask and Capture are paused in ${ws} until the credits reset on ${resets}. Pages, search and editing work as usual.`,
        'Upgrade the plan or add credits to turn them back on now.',
      ],
      unit: credits,
      resets: true,
    },
    indexing_reached: {
      subject: `${ws} has paused indexing for this month`,
      eyebrow: 'Limit reached',
      paragraphs: [
        `${ws} has used this month's indexing credits. New and changed pages wait to be indexed until ${resets}, so search and Ask won't find them until then.`,
        'Upgrade the plan to index them now.',
      ],
      unit: index,
      resets: true,
    },
    storage_nearing: {
      subject: `${ws} is close to its storage limit`,
      eyebrow: 'Nearing a limit',
      paragraphs: [`${ws} has used most of its storage. Uploads stop once it's full.`, 'Upgrade the plan for more room, or delete files you no longer need.'],
      unit: bytes,
      resets: false,
    },
    storage_reached: {
      subject: `${ws} is out of storage`,
      eyebrow: 'Limit reached',
      paragraphs: [`${ws} has used all its storage, so new uploads are refused. Everything already there stays as it is.`, 'Upgrade the plan for more room, or delete files you no longer need.'],
      unit: bytes,
      resets: false,
    },
    seats_reached: {
      subject: `${ws} is using all its seats`,
      eyebrow: 'Limit reached',
      paragraphs: [`Every seat in ${ws} is taken, so nobody else can be invited as a member or admin. Viewers don't take a seat.`, 'Upgrade the plan to invite more people.'],
      unit: seats,
      resets: false,
    },
  };
  const c = copy[o.kind];
  return {
    subject: c.subject,
    preheader: c.paragraphs[0]!,
    eyebrow: c.eyebrow,
    heading: c.subject,
    workspaceName: ws,
    paragraphs: c.paragraphs,
    facts: [
      { label: 'Used', value: c.unit(o.used) },
      { label: 'Limit', value: c.unit(o.limit) },
      ...(c.resets ? [{ label: 'Resets on', value: resets }] : []),
    ],
    button: { label: 'Upgrade', url: o.upgradeUrl },
    reason: `You're receiving this because you're an owner or admin of ${ws}.`,
  };
}
