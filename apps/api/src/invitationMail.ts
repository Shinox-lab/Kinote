import { eq } from 'drizzle-orm';
import { getDb, hitLimit, tenants, users, withTenantTx } from '@kinote/db';
import type { InviteMemberResponse } from '@kinote/contracts';
import type { Actor } from '@kinote/core';
import { emails } from '@kinote/shared';
import { composeMail, trySend, type Mailer } from './mail.js';

/**
 * Invitation emails one workspace can send an hour. Anyone may create a
 * workspace where sign-up is open, so this keeps the server from being an
 * open relay for invitations to arbitrary addresses.
 */
export const INVITATION_EMAILS_PER_HOUR = 20;

/**
 * Emails a fresh invitation's link to the invitee. True when it went; false
 * when the workspace has used its hourly emails or the mail server failed
 * (logged), and the admin sends the link themselves.
 */
export async function emailInvitation(
  mailer: Mailer,
  actor: Actor,
  invited: Omit<InviteMemberResponse, 'emailed'>,
  log: { error: (obj: object, msg: string) => void }
): Promise<boolean> {
  const { allowed } = await hitLimit(`invite-mail:${actor.tenantId}`, INVITATION_EMAILS_PER_HOUR, 60 * 60 * 1000);
  if (!allowed) return false;

  const [tenant] = await withTenantTx(actor.tenantId, (tx) =>
    tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, actor.tenantId))
  );
  const [inviter] = await getDb().select({ name: users.name }).from(users).where(eq(users.id, actor.principalId));
  if (!tenant) return false;

  const { email, role, expiresAt } = invited.invitation;
  const link = `${mailer.publicUrl}/accept-invite/${encodeURIComponent(invited.acceptToken)}`;
  return trySend(
    mailer,
    composeMail(
      mailer,
      email,
      emails.invitation({ inviter: inviter?.name ?? null, workspaceName: tenant.name, role, email, url: link, until: new Date(expiresAt) })
    ),
    log
  );
}
