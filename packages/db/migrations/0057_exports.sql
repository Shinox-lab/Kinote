-- Whole-workspace export (docs/superpowers/specs/2026-12-18-workspace-export-design.md): one row per export a tenant
-- admin starts. The zip lives in the tenant's storage under exports/<id>.zip until expires_at (7 days after it is
-- ready). The build runs beside the worker's job loop: heartbeat_at shows it is alive, attempts numbers its runs.
-- One queued or running export per workspace. Hand-written.
CREATE TABLE "exports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "requested_by" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "status" text DEFAULT 'queued' NOT NULL CHECK ("status" IN ('queued', 'running', 'ready', 'failed', 'expired')),
  "attempts" integer DEFAULT 0 NOT NULL,
  "heartbeat_at" timestamp with time zone,
  "progress_done" integer DEFAULT 0 NOT NULL,
  "progress_total" integer DEFAULT 0 NOT NULL,
  "object_key" text,
  "size_bytes" bigint,
  "error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  "expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "exports_one_active_idx" ON "exports" ("tenant_id") WHERE "status" IN ('queued', 'running');
--> statement-breakpoint
CREATE INDEX "exports_tenant_created_idx" ON "exports" ("tenant_id", "created_at");
--> statement-breakpoint
ALTER TABLE public.exports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.exports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_policy ON public.exports
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
