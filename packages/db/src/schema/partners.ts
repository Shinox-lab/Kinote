import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './foundations.js';

// Partner accounts (migration 0061). Global like users and sessions (no tenant_id, no RLS): a partner's call finds
// its account before any workspace is known. Ids, dates and key hashes only, never a client's content.

export const partners = pgTable('partners', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Short name, e.g. `shinox`; the control plane knows the partner by it. */
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  /** Owns the partner's workspaces; has no password and an address that cannot receive mail. */
  serviceUserId: uuid('service_user_id')
    .notNull()
    .references(() => users.id),
  /** How many accounts may be open at once. */
  maxAccounts: integer('max_accounts').notNull().default(500),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const partnerCredentials = pgTable(
  'partner_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id),
    /** SHA-256 of the credential; the credential itself is shown once. */
    tokenHash: text('token_hash').notNull().unique(),
    tokenPrefix: text('token_prefix').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [index('partner_credentials_partner_idx').on(t.partnerId)]
);

/** What was done through the partner API or the server command; it outlives an erased account. */
export const partnerEvents = pgTable(
  'partner_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id),
    /** Null for a server command. */
    credentialId: uuid('credential_id'),
    action: text('action').notNull(),
    externalId: uuid('external_id'),
    workspaceId: uuid('workspace_id'),
    /** `ok` or the error code. */
    outcome: text('outcome').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('partner_events_partner_idx').on(t.partnerId, t.createdAt)]
);

/** A closed account is erased this many days after closing (migration 0063 checks the same number). */
export const KEEP_CLOSED_DAYS = 30;

/** The folder pages made with an account, by their key in the partner API. */
export type PartnerFolders = Record<
  'topics' | 'website' | 'files' | 'treatments' | 'care_guides' | 'promotions' | 'policies',
  string
>;

export const partnerAccounts = pgTable(
  'partner_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id),
    /** The partner's own id for its client; unique per partner. */
    externalId: uuid('external_id').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .unique()
      .references(() => tenants.id),
    spaceId: uuid('space_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    folders: jsonb('folders').$type<PartnerFolders>().notNull(),
    templateKey: text('template_key').notNull(),
    templateVersion: integer('template_version').notNull(),
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('partner_accounts_external_idx').on(t.partnerId, t.externalId),
    index('partner_accounts_closed_idx').on(t.closedAt).where(sql`${t.closedAt} IS NOT NULL`),
  ]
);
