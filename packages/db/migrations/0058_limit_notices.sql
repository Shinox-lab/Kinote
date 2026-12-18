-- Limit emails (Kinote-SaaS docs/superpowers/specs/2026-12-17-billing-launch-design.md, "Change 3"): one row per
-- workspace, billing period and kind of email sent, so the worker's sweep sends each once per period.
CREATE TABLE "limit_notices" (
  "tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
  "period_key" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('credits_nearing', 'credits_reached', 'indexing_reached', 'storage_nearing', 'storage_reached', 'seats_reached')),
  "sent_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("tenant_id", "period_key", "kind")
);
--> statement-breakpoint
ALTER TABLE public.limit_notices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.limit_notices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_policy ON public.limit_notices
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
--> statement-breakpoint
-- The sweep runs with no tenant context, so it finds the live workspaces that have limits here (ids only, as
-- tenants_with_due_jobs in 0006), then reads each inside its own tenant transaction.
CREATE FUNCTION public.tenants_with_limits()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT l.tenant_id
  FROM public.tenant_limits l
  JOIN public.tenants t ON t.id = l.tenant_id
  WHERE t.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tenants_with_limits() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.tenants_with_limits() TO kinote_app;
