-- Why a key was last turned away at sign-in, and how often today (UTC), for the Agents page.
ALTER TABLE "agent_tokens" ADD COLUMN "last_refused_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD COLUMN "last_refused_reason" text;
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD COLUMN "refused_day" date;
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD COLUMN "refused_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_last_refused_reason_check" CHECK ("last_refused_reason" IN ('expired', 'revoked', 'agent_disabled', 'owner_left'));
--> statement-breakpoint
-- An agent's own audit rows by time: its refused tool calls (Agents page) and what Stop and undo reverses.
CREATE INDEX "audit_events_actor_idx" ON "audit_events" ("tenant_id", "actor_id", "created_at");
