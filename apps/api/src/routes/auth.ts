import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, ne, sql } from 'drizzle-orm';
import { getDb, hitLimit, partnerPersonOf, rowsOf, users } from '@kinote/db';
import {
  AppError,
  SignInRequestSchema,
  SignUpRequestSchema,
  TenantRoleSchema,
  AuthResponseSchema,
  AuthConfigSchema,
  ChangePasswordRequestSchema,
  OwnLoginRequestSchema,
  VerifyEmailRequestSchema,
  InvitationPreviewSchema,
  PartnerSignInRequestSchema,
  PasswordResetConfirmSchema,
  PasswordResetRequestSchema,
  SignUpPendingSchema,
  MeResponseSchema,
  UpdateMeRequestSchema,
  UpdateMeResponseSchema,
  type SignUpMode,
  type AuthResponse,
  type AuthUser,
  type MeResponse,
} from '@kinote/contracts';
import { assertPasswordAllowed, getDummyHash, hashPassword, isUsableHash, verifyPassword } from '../auth/password.js';
import { revokeAllSessions, revokeSession } from '../auth/sessions.js';
import { consumeEmailToken, createEmailToken, peekEmailToken } from '../auth/emailTokens.js';
import { composeMail, trySend, type Mail, type Mailer } from '../mail.js';
import { emails } from '@kinote/shared';
import { mailPasswordChanged, mailWelcome } from '../accountMail.js';
import { assertSignInAllowed, recordFailedSignIn, recordSuccessfulSignIn } from '../auth/signInThrottle.js';
import type { AuthSession } from '../auth/actor.js';
import { parseReply } from '../reply.js';
import { askOwnLogin, assertMaySignIn, confirmOwnLogin, openPasswordSession, pendingLogin, useSignInLink } from '../partner/people.js';
import { previewInvitation, signUpWithInvitation } from './foundations.js';

export interface AuthRateLimit {
  max: number;
  timeWindow: string;
}

function toAuthUser(user: { id: string; email: string; name: string }): AuthUser {
  return { id: user.id, email: user.email, name: user.name };
}

async function authResponse(user: AuthUser, joined?: AuthResponse['joined']): Promise<AuthResponse> {
  const session = await openPasswordSession(user.id);
  return parseReply(AuthResponseSchema, {
    user,
    session: { token: session.token, expiresAt: session.expiresAt.toISOString() },
    ...(joined ? { joined } : {}),
  });
}

function sessionOf(req: FastifyRequest): AuthSession {
  if (!req.authSession) throw new AppError('unauthenticated');
  return req.authSession;
}

/** SIGNUP_MODE as configured; `auto` is resolved per request by resolveSignUpMode. */
export type SignUpModeSetting = 'auto' | SignUpMode;

/**
 * The sign-up mode in force: `auto` is `open` until the first real account
 * exists (demo people, who can never sign in, don't count) and `invite` after.
 */
export async function resolveSignUpMode(setting: SignUpModeSetting): Promise<SignUpMode> {
  if (setting !== 'auto') return setting;
  const rows = rowsOf<{ exists: boolean }>(
    await getDb().execute(sql`SELECT EXISTS (SELECT 1 FROM users WHERE password_hash <> '!') AS exists`)
  );
  return rows[0]?.exists ? 'invite' : 'open';
}

/** Sign-up, sign-in, sign-out and /me. Must be registered after @fastify/rate-limit. */
export async function authRoutes(
  app: FastifyInstance,
  opts: { authRateLimit: AuthRateLimit; signUpMode: SignUpModeSetting; maxUploadBytes: number; mailer?: Mailer }
): Promise<void> {
  const { mailer } = opts;
  const rateLimit = { max: opts.authRateLimit.max, timeWindow: opts.authRateLimit.timeWindow };
  // Compute the dummy hash before serving, so even the first unknown-email
  // sign-in costs exactly one verification.
  await getDummyHash();

  /** What the sign-up page offers: open, by invitation, or nothing. */
  app.get('/api/v1/auth/config', { config: { auth: 'public' } }, async (_req, reply) => {
    return reply.send(
      parseReply(AuthConfigSchema, { signUpMode: await resolveSignUpMode(opts.signUpMode), emailEnabled: mailer !== undefined })
    );
  });

  /** The invited email and workspace behind an invitation link (counted with sign-up attempts). */
  app.post('/api/v1/auth/invitation', { config: { auth: 'public', rateLimit } }, async (req, reply) => {
    return reply.send(parseReply(InvitationPreviewSchema, await previewInvitation(req.body)));
  });

  app.post(
    '/api/v1/auth/sign-up',
    { config: { auth: 'public', rateLimit } },
    async (req, reply) => {
      const parsed = SignUpRequestSchema.parse(req.body);
      const mode = await resolveSignUpMode(opts.signUpMode);
      if (mode === 'closed') throw new AppError('signup_closed');

      if (parsed.invitation_token !== undefined) {
        // An invitation decides the email and the workspace; allowed in open and invite mode.
        // Checked before the invitation is used, so a refused password leaves it working.
        const { email: invited } = await previewInvitation({ token: parsed.invitation_token });
        assertPasswordAllowed(parsed.password, invited);
        const passwordHash = await hashPassword(parsed.password);
        const { user, joined } = await signUpWithInvitation({
          token: parsed.invitation_token,
          name: parsed.name,
          passwordHash,
        });
        return reply.status(201).send(await authResponse(toAuthUser(user), joined));
      }

      if (mode === 'invite') throw new AppError('signup_invite_only');
      const email = parsed.email!;
      assertPasswordAllowed(parsed.password, email);
      const passwordHash = await hashPassword(parsed.password);

      if (mailer) {
        // With email, the answer never says whether the address already has an
        // account: both get 202, and the email says what to do next. The new
        // account is unverified (no invitations) until its link is opened.
        const [existing] = await getDb().select({ id: users.id }).from(users).where(eq(users.email, email));
        if (existing) {
          await sendMail(
            req,
            mailer,
            composeMail(
              mailer,
              email,
              emails.accountExists({ email, signInUrl: `${mailer.publicUrl}/sign-in`, resetUrl: `${mailer.publicUrl}/forgot-password` })
            )
          );
        } else {
          const [user] = await getDb().insert(users).values({ email, name: parsed.name, passwordHash }).returning();
          await sendVerification(req, mailer, user!);
        }
        return reply.status(202).send(parseReply(SignUpPendingSchema, { checkEmail: true }));
      }

      // Without email nothing can be verified. A duplicate email violates
      // users_email_unique -> 409 email_taken (mapDbError).
      const [user] = await getDb().insert(users).values({ email, name: parsed.name, passwordHash }).returning();
      return reply.status(201).send(await authResponse(toAuthUser(user)));
    }
  );

  app.post(
    '/api/v1/auth/sign-in',
    { config: { auth: 'public', rateLimit } },
    async (req, reply) => {
      const parsed = SignInRequestSchema.parse(req.body);
      await assertSignInAllowed(parsed.email, reply);
      const [user] = await getDb().select().from(users).where(eq(users.email, parsed.email));
      // Always run one argon2 verification so unknown emails, placeholder
      // accounts and wrong passwords cost the same and answer identically.
      const usable = user !== undefined && isUsableHash(user.passwordHash);
      const ok = await verifyPassword(
        parsed.password,
        usable ? user.passwordHash : await getDummyHash()
      );
      if (!usable || !ok) {
        await recordFailedSignIn(parsed.email);
        throw new AppError('invalid_credentials');
      }
      await recordSuccessfulSignIn(parsed.email);
      if (mailer && !user.emailVerifiedAt) {
        // An unconfirmed account gets no session: otherwise whoever registered
        // someone else's address first could stay signed in to it after the
        // real owner confirms it. The right password earns a fresh link.
        const { allowed } = await hitLimit(`verify-resend:${user.id}`, 3, 60 * 60 * 1000);
        if (allowed) await sendVerification(req, mailer, user);
        throw new AppError('email_unverified');
      }
      return reply.status(200).send(await authResponse(toAuthUser(user)));
    }
  );

  /** Exchanges the one-time link a partner made for a person of its client's. */
  app.post('/api/v1/auth/partner-sign-in', { config: { auth: 'public', rateLimit } }, async (req, reply) => {
    const { token } = PartnerSignInRequestSchema.parse(req.body);
    return reply.header('cache-control', 'no-store').send(parseReply(AuthResponseSchema, await useSignInLink(token)));
  });

  /**
   * Someone a partner let in asks for a login of their own. The answer never says whether the address has an account:
   * the email does. The password is chosen here, where they are signed in, and asked for again with the link, so an
   * address typed wrong lets nobody in.
   */
  app.post('/api/v1/auth/own-login', { config: { auth: 'session', rateLimit } }, async (req, reply) => {
    const { userId } = sessionOf(req);
    const { email, password } = OwnLoginRequestSchema.parse(req.body);
    // Asked first, so nobody else spends a try or a hash.
    if (!mailer || !(await partnerPersonOf(getDb(), userId))?.ownLoginAllowed) throw new AppError('forbidden');
    assertPasswordAllowed(password, email);
    for (const [key, max] of [[`own-login:${userId}`, 5], [`own-login-to:${email}`, 5]] as const) {
      if (!(await hitLimit(key, max, 60 * 60 * 1000)).allowed) throw new AppError('rate_limited');
    }
    const asked = await askOwnLogin(userId, { email, passwordHash: await hashPassword(password) });
    const content = asked.taken
      ? emails.ownLoginTaken({ email, signInUrl: `${mailer.publicUrl}/sign-in` })
      : emails.ownLogin({ email, workspaceName: asked.workspaceName, url: `${mailer.publicUrl}/own-login#${asked.secret}` });
    await sendMail(req, mailer, composeMail(mailer, email, content));
    return reply.status(202).send(parseReply(SignUpPendingSchema, { checkEmail: true }));
  });

  /** Opens that link: with the password they chose, the login is theirs and they are signed in. */
  app.post('/api/v1/auth/own-login/confirm', { config: { auth: 'public', rateLimit } }, async (req, reply) => {
    const { token, password } = VerifyEmailRequestSchema.parse(req.body);
    const pending = await pendingLogin(token);
    if (!pending) throw new AppError('link_invalid');
    await assertSignInAllowed(pending.email, reply);
    if (!(await verifyPassword(password, pending.passwordHash))) {
      await recordFailedSignIn(pending.email);
      throw new AppError('invalid_credentials');
    }
    const user = await confirmOwnLogin(token, pending.userId);
    await recordSuccessfulSignIn(user.email);
    return reply.send(await authResponse(user));
  });

  app.post('/api/v1/auth/sign-out', { config: { auth: 'session' } }, async (req, reply) => {
    await revokeSession(sessionOf(req).token);
    return reply.status(204).send();
  });

  /**
   * Opens a verification link: the address is the person's, and they are
   * signed in. It takes the account's password too, so the owner of an inbox
   * can't activate (and then use) an account someone else registered with it
   * and holds the password to; that person sets a new password instead.
   */
  app.post('/api/v1/auth/verify', { config: { auth: 'public', rateLimit } }, async (req, reply) => {
    const parsed = VerifyEmailRequestSchema.parse(req.body);
    const userId = await peekEmailToken(parsed.token, 'verify');
    if (!userId) throw new AppError('link_invalid');
    const [owner] = await getDb().select().from(users).where(eq(users.id, userId));
    if (!owner || !isUsableHash(owner.passwordHash)) throw new AppError('link_invalid');
    await assertSignInAllowed(owner.email, reply);
    if (!(await verifyPassword(parsed.password, owner.passwordHash))) {
      await recordFailedSignIn(owner.email);
      throw new AppError('invalid_credentials');
    }
    if ((await consumeEmailToken(parsed.token, 'verify')) !== userId) throw new AppError('link_invalid');
    const [user] = await getDb()
      .update(users)
      .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
      .where(eq(users.id, userId))
      .returning();
    if (!user) throw new AppError('link_invalid');
    await recordSuccessfulSignIn(user.email);
    // Welcome once: the first time the address is confirmed.
    if (mailer && !owner.emailVerifiedAt) await mailWelcome(mailer, user, req.log);
    return reply.send(await authResponse(toAuthUser(user)));
  });

  /**
   * Sends the signed-in person a new verification link (a few an hour). With
   * email on, an unconfirmed account can't sign in (sign-in sends the link);
   * this serves sessions from before email was turned on.
   */
  app.post('/api/v1/auth/verify/resend', { config: { auth: 'session' } }, async (req, reply) => {
    const { userId } = sessionOf(req);
    if (!mailer) return reply.status(204).send();
    const [user] = await getDb().select().from(users).where(eq(users.id, userId));
    if (!user || user.emailVerifiedAt) return reply.status(204).send();
    const { allowed } = await hitLimit(`verify-resend:${userId}`, 3, 60 * 60 * 1000);
    if (!allowed) throw new AppError('rate_limited');
    await sendVerification(req, mailer, user);
    return reply.status(204).send();
  });

  /**
   * "Forgot your password?": always 202, whether or not the address has an
   * account; only an existing account gets the email (a few an hour per address).
   */
  app.post('/api/v1/auth/password-reset/request', { config: { auth: 'public', rateLimit } }, async (req, reply) => {
    const { email } = PasswordResetRequestSchema.parse(req.body);
    if (mailer) {
      const [user] = await getDb().select().from(users).where(eq(users.email, email));
      const { allowed } = await hitLimit(`reset-request:${email}`, 3, 60 * 60 * 1000);
      if (user && isUsableHash(user.passwordHash) && allowed) {
        const token = await createEmailToken(user.id, 'reset');
        await sendMail(
          req,
          mailer,
          composeMail(mailer, user.email, emails.passwordReset({ email: user.email, url: `${mailer.publicUrl}/reset-password/${token}` }))
        );
      }
    }
    return reply.status(202).send();
  });

  /**
   * Sets a new password from a reset link (an email link or the operator's
   * CLI) or a new instance's setup link (POST /internal/v1/bootstrap). Opening
   * it proves the address too, so the email counts as verified. Every existing
   * session ends; the answer signs the person in afresh.
   */
  app.post('/api/v1/auth/password-reset/confirm', { config: { auth: 'public', rateLimit } }, async (req, reply) => {
    const parsed = PasswordResetConfirmSchema.parse(req.body);
    // Checked before the link is used, so a refused password leaves it working.
    const purpose = (await peekEmailToken(parsed.token, 'reset')) ? 'reset' : 'setup';
    const owner = await peekEmailToken(parsed.token, purpose);
    if (!owner) throw new AppError('link_invalid');
    const [account] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, owner));
    assertPasswordAllowed(parsed.password, account?.email);
    await assertMaySignIn(owner);
    const passwordHash = await hashPassword(parsed.password);
    const userId = await consumeEmailToken(parsed.token, purpose);
    if (!userId) throw new AppError('link_invalid');
    const [user] = await getDb()
      .update(users)
      .set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
      // Only a setup link gives a first password: one taken away while this ran stays away.
      .where(and(eq(users.id, userId), purpose === 'reset' ? ne(users.passwordHash, '!') : undefined))
      .returning();
    if (!user) throw new AppError('link_invalid');
    await revokeAllSessions(userId);
    await recordSuccessfulSignIn(user.email);
    // A reset changed a password; a new instance's setup link set the first one, which needs no warning.
    if (mailer && purpose === 'reset') await mailPasswordChanged(mailer, user.email, req.log);
    return reply.send(await authResponse(toAuthUser(user)));
  });

  /** Changes the signed-in person's password; every other session of theirs ends. */
  app.post('/api/v1/auth/password', { config: { auth: 'session', rateLimit } }, async (req, reply) => {
    const session = sessionOf(req);
    const parsed = ChangePasswordRequestSchema.parse(req.body);
    const [user] = await getDb().select().from(users).where(eq(users.id, session.userId));
    if (!user || !isUsableHash(user.passwordHash) || !(await verifyPassword(parsed.current_password, user.passwordHash))) {
      throw new AppError('invalid_credentials');
    }
    assertPasswordAllowed(parsed.new_password, user.email);
    const [changed] = await getDb()
      .update(users)
      .set({ passwordHash: await hashPassword(parsed.new_password) })
      // Only over the password just checked: a login taken away meanwhile stays away.
      .where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash)))
      .returning({ id: users.id });
    if (!changed) throw new AppError('invalid_credentials');
    await revokeAllSessions(user.id, { except: session.token });
    if (mailer) await mailPasswordChanged(mailer, user.email, req.log);
    return reply.status(204).send();
  });

  /** Ends every session of the signed-in person, this one included. */
  app.post('/api/v1/auth/sign-out-all', { config: { auth: 'session' } }, async (req, reply) => {
    await revokeAllSessions(sessionOf(req).userId);
    return reply.status(204).send();
  });

  // Not for a person a partner let in: the partner says who they are (left out of ALLOWED_ROUTES).
  app.patch('/api/v1/me', { config: { auth: 'session' } }, async (req, reply) => {
    const { name } = UpdateMeRequestSchema.parse(req.body);
    const [user] = await getDb().update(users).set({ name }).where(eq(users.id, sessionOf(req).userId)).returning();
    if (!user) throw new AppError('unauthenticated');
    return reply.send(parseReply(UpdateMeResponseSchema, { user: toAuthUser(user) }));
  });

  app.get('/api/v1/me', { config: { auth: 'session' } }, async (req, reply) => {
    const { userId } = sessionOf(req);
    const [user] = await getDb().select().from(users).where(eq(users.id, userId));
    if (!user) throw new AppError('unauthenticated');
    const rows = rowsOf<{ tenant_id: string; name: string; slug: string; role: string }>(
      await getDb().execute(sql`SELECT tenant_id, name, slug, role FROM my_tenants(${userId}::uuid)`)
    );
    const person = await partnerPersonOf(getDb(), userId);
    const ownLogin = !person ? undefined : isUsableHash(user.passwordHash) ? 'set' : person.ownLoginAllowed && mailer ? 'offered' : undefined;
    const body: MeResponse = {
      user: toAuthUser(user),
      memberships: rows.map((r) => ({
        tenant: { id: r.tenant_id, name: r.name, slug: r.slug },
        role: TenantRoleSchema.parse(r.role),
      })),
      partnerSignIn: person !== null,
      ...(ownLogin ? { ownLogin } : {}),
      maxUploadBytes: opts.maxUploadBytes,
    };
    return reply.send(parseReply(MeResponseSchema, body));
  });
}

/** Sends a mail; a failure is logged and not shown, so the answer never depends on the mail server. */
async function sendMail(req: FastifyRequest, mailer: Mailer, mail: Mail): Promise<void> {
  await trySend(mailer, mail, req.log);
}

async function sendVerification(req: FastifyRequest, mailer: Mailer, user: { id: string; email: string }): Promise<void> {
  const token = await createEmailToken(user.id, 'verify');
  await sendMail(
    req,
    mailer,
    composeMail(
      mailer,
      user.email,
      emails.verifyEmail({ email: user.email, url: `${mailer.publicUrl}/verify-email/${token}`, forgotUrl: `${mailer.publicUrl}/forgot-password` })
    )
  );
}
