import { z } from 'zod';

// The partner API (/api/v1/partner/): how a partner opens and runs its clients' accounts.
// Fields are snake_case. Described for partners in docs/partner-api.md.

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The partner's own id for its client; compared in lowercase, so one client is never two accounts. */
export const PartnerExternalIdSchema = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());

export const OpenAccountSchema = z
  .object({
    external_id: PartnerExternalIdSchema,
    name: z.string().trim().min(1).max(120),
    template: z.string(),
    /** Checked and otherwise unused: Kinote works in UTC. */
    timezone: z.string().max(100).refine(isTimeZone, 'not a time zone'),
  })
  .strict();

export const PartnerKeySchema = z.object({
  id: z.string().uuid(),
  prefix: z.string(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  last_used_at: z.string().nullable(),
});

export const PartnerAccountSchema = z.object({
  external_id: z.string().uuid(),
  account_id: z.string().uuid(),
  state: z.enum(['ready', 'suspended', 'closed']),
  /** For a closed account: when its content is erased. */
  content_kept_until: z.string().nullable(),
  mcp_url: z.string(),
  space: z.object({ id: z.string().uuid(), name: z.string() }),
  /** Holds the Website folder: the client's people may read it, only the key may change it. */
  website_space: z.object({ id: z.string().uuid(), name: z.string() }),
  folders: z.object({
    topics: z.string().uuid(),
    website: z.string().uuid(),
    files: z.string().uuid(),
    treatments: z.string().uuid(),
    care_guides: z.string().uuid(),
    promotions: z.string().uuid(),
    policies: z.string().uuid(),
  }),
  template: z.object({
    key: z.string(),
    version: z.number().int(),
    suggested_topics: z.array(z.object({ key: z.string(), title: z.string() })),
  }),
  keys: z.array(PartnerKeySchema),
  /** Only in the answer that made the key: the secret is never shown again. */
  key: z.object({ id: z.string().uuid(), secret: z.string(), expires_at: z.string() }).nullable(),
});
export type PartnerAccount = z.infer<typeof PartnerAccountSchema>;

export const SignInLinkRequestSchema = z
  .object({
    /** The partner's own id for the person. No `@`: a person is never found by an email address. */
    person_ref: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/),
    name: z.string().trim().min(1).max(120),
    /** Whether they may set up a login of their own. False takes one away; left out, nothing about it changes. */
    own_login: z.boolean().optional(),
  })
  .strict();

export const SignInLinkSchema = z.object({ url: z.string(), expires_at: z.string() });
export type SignInLink = z.infer<typeof SignInLinkSchema>;

export const PartnerPeopleSchema = z.object({
  people: z.array(
    z.object({
      person_ref: z.string(),
      name: z.string(),
      created_at: z.string(),
      last_sign_in_at: z.string().nullable(),
      /** A login of their own: may not have one, may set one up, or has. */
      own_login: z.enum(['no', 'allowed', 'set']),
    })
  ),
});
export type PartnerPeople = z.infer<typeof PartnerPeopleSchema>;

/** POST /api/v1/auth/partner-sign-in: the secret of a sign-in link. */
export const PartnerSignInRequestSchema = z.object({ token: z.string().max(200) }).strict();
