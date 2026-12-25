-- Partner accounts: a partner (the booking platform) opens a client's workspace by API.
-- All four tables are global (no tenant_id, no RLS), like users and sessions: a partner's call must find its
-- account before any workspace is known. They hold ids, dates and key hashes, never a client's content.
CREATE TABLE "partners" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "key" text NOT NULL,
  "name" text NOT NULL,
  -- Owns the partner's workspaces. No password (hash '!') and an address ending in .invalid: nobody signs in as it.
  "service_user_id" uuid NOT NULL REFERENCES "users"("id"),
  "max_accounts" integer DEFAULT 500 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "partners_key_unique" UNIQUE ("key"),
  CONSTRAINT "partners_key_check" CHECK ("key" ~ '^[a-z0-9-]{2,40}$')
);
--> statement-breakpoint
CREATE TABLE "partner_credentials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "partner_id" uuid NOT NULL REFERENCES "partners"("id"),
  -- Only the SHA-256 of the credential is kept; the prefix tells credentials apart in a list.
  "token_hash" text NOT NULL,
  "token_prefix" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_used_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  CONSTRAINT "partner_credentials_token_hash_unique" UNIQUE ("token_hash")
);
--> statement-breakpoint
CREATE INDEX "partner_credentials_partner_idx" ON "partner_credentials" ("partner_id");
--> statement-breakpoint
-- What was done through the partner API or its server command. No reference to an account or a workspace on
-- purpose: the log outlives an erased account.
CREATE TABLE "partner_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "partner_id" uuid NOT NULL REFERENCES "partners"("id"),
  "credential_id" uuid,
  "action" text NOT NULL,
  "external_id" uuid,
  "workspace_id" uuid,
  "outcome" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "partner_events_partner_idx" ON "partner_events" ("partner_id", "created_at");
--> statement-breakpoint
CREATE TABLE "partner_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "partner_id" uuid NOT NULL REFERENCES "partners"("id"),
  -- The partner's own id for its client.
  "external_id" uuid NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "space_id" uuid NOT NULL,
  "agent_id" uuid NOT NULL,
  "folders" jsonb NOT NULL,
  "template_key" text NOT NULL,
  "template_version" integer NOT NULL,
  "suspended_at" timestamp with time zone,
  "closed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "partner_accounts_workspace_unique" UNIQUE ("workspace_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "partner_accounts_external_idx" ON "partner_accounts" ("partner_id", "external_id");
--> statement-breakpoint
CREATE INDEX "partner_accounts_closed_idx" ON "partner_accounts" ("closed_at") WHERE "closed_at" IS NOT NULL;
