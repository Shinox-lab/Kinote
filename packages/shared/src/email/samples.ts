// One sample of every email, for the preview page and the catalog test.
import type { EmailContent } from './render.js';
import * as en from './en.js';

const app = 'https://app.getkinote.app';

export const EMAIL_SAMPLES: Record<string, EmailContent> = {
  'verify-email': en.verifyEmail({ email: 'mira@example.com', url: `${app}/verify-email/lwe_sample`, forgotUrl: `${app}/forgot-password` }),
  'account-exists': en.accountExists({ email: 'mira@example.com', signInUrl: `${app}/sign-in`, resetUrl: `${app}/forgot-password` }),
  'password-reset': en.passwordReset({ email: 'mira@example.com', url: `${app}/reset-password/lwe_sample` }),
  invitation: en.invitation({
    inviter: 'Mira Tan',
    workspaceName: 'Surf studio',
    role: 'member',
    email: 'sam@example.com',
    url: `${app}/accept-invite/sample`,
    until: new Date('2027-01-24T00:00:00Z'),
  }),
};
