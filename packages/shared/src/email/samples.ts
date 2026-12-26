// One sample of every email, for the preview page and the catalog test.
import type { EmailContent } from './render.js';
import * as en from './en.js';

const app = 'https://app.getkinote.app';

export const EMAIL_SAMPLES: Record<string, EmailContent> = {
  'verify-email': en.verifyEmail({ email: 'mira@example.com', url: `${app}/verify-email/lwe_sample`, forgotUrl: `${app}/forgot-password` }),
  'account-exists': en.accountExists({ email: 'mira@example.com', signInUrl: `${app}/sign-in`, resetUrl: `${app}/forgot-password` }),
  'own-login': en.ownLogin({ email: 'mira@example.com', workspaceName: 'Surf studio', url: `${app}/own-login#lwpl_sample` }),
  'own-login-taken': en.ownLoginTaken({ email: 'mira@example.com', signInUrl: `${app}/sign-in` }),
  'password-reset': en.passwordReset({ email: 'mira@example.com', url: `${app}/reset-password/lwe_sample` }),
  invitation: en.invitation({
    inviter: 'Mira Tan',
    workspaceName: 'Surf studio',
    role: 'member',
    email: 'sam@example.com',
    url: `${app}/accept-invite/sample`,
    until: new Date('2027-01-24T00:00:00Z'),
  }),
  welcome: en.welcome({ name: 'Mira', email: 'mira@example.com', startUrl: `${app}/new-workspace`, hasWorkspace: false }),
  'password-changed': en.passwordChanged({ email: 'mira@example.com', when: new Date('2027-01-17T09:30:00Z'), resetUrl: `${app}/forgot-password` }),
  'new-connection': en.newConnection({
    email: 'mira@example.com',
    connection: { kind: 'agent-token', agentName: 'Docs bot' },
    workspaceName: 'Surf studio',
    when: new Date('2027-01-17T09:30:00Z'),
    manageUrl: `${app}/w/surf-studio/admin/agents`,
    resetUrl: `${app}/forgot-password`,
  }),
  'export-ready': en.exportReady({ workspaceName: 'Surf studio', email: 'mira@example.com', url: `${app}/w/surf-studio/admin/workspace`, days: 7 }),
  'workspace-deleted': en.workspaceDeleted({ workspaceName: 'Surf studio', byName: 'Mira Tan', when: new Date('2027-01-17T09:30:00Z'), email: 'sam@example.com' }),
  'new-connection-app': en.newConnection({
    email: 'mira@example.com',
    connection: { kind: 'app', clientName: 'Claude Code' },
    workspaceName: 'Surf studio',
    when: new Date('2027-01-17T09:30:00Z'),
    manageUrl: `${app}/w/surf-studio/admin/agents`,
    resetUrl: `${app}/forgot-password`,
  }),
  ...Object.fromEntries(
    (
      [
        ['credits_nearing', 1000, 1000],
        ['credits_reached', 1100, 1000],
        ['indexing_reached', 220, 200],
        ['storage_nearing', 8.6 * 1024 ** 3, 10 * 1024 ** 3],
        ['storage_reached', 10 * 1024 ** 3, 10 * 1024 ** 3],
        ['seats_reached', 5, 5],
      ] as const
    ).map(([kind, used, limit]) => [
      `limit-${kind.replace('_', '-')}`,
      en.limitNotice({ kind, workspaceName: 'Surf studio', used, limit, resetsOn: new Date('2026-12-17T00:00:00Z'), upgradeUrl: 'https://console.getkinote.app/portal' }),
    ])
  ),
};
