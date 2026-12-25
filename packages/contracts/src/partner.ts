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
