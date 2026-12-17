-- The demo marker gets its own column: tenants.demo_seeded_at (when the demo content last went in; null = not a demo
-- workspace). plan = 'demo' hid the real plan from the Usage page, the Free workspace cap and the control plane's
-- drift check. wipe_demo_workspace (0036) now reads the column and refuses what would destroy a customer's work:
-- any wipe on a paid plan, and a purge of a workspace with content of its own (a document or version created after
-- the demo went in). Hand-written, following 0036's format.
ALTER TABLE "tenants" ADD COLUMN "demo_seeded_at" timestamp with time zone;
--> statement-breakpoint
-- Existing demo workspaces: the demo went in no later than the newest document or version a demo colleague made
-- (else the first document, else now). Too early only counts more as their own, which keeps it on delete.
UPDATE public.tenants t SET demo_seeded_at = coalesce(
  (SELECT max(v.created_at) FROM public.versions v JOIN public.users u ON u.id = v.created_by
    WHERE v.tenant_id = t.id AND u.email LIKE '%@demo.example'),
  (SELECT max(d.created_at) FROM public.documents d JOIN public.users u ON u.id = d.created_by
    WHERE d.tenant_id = t.id AND u.email LIKE '%@demo.example'),
  (SELECT min(d.created_at) FROM public.documents d WHERE d.tenant_id = t.id),
  now()
)
WHERE t.plan = 'demo';
--> statement-breakpoint
-- Their plan becomes one other than the default (Free) one, so a paying workspace is never wiped before the control
-- plane pushes its real plan at the next sync: 'standard', or 'unsynced' where the default plan is called 'standard'.
UPDATE public.tenants SET plan = CASE
  WHEN EXISTS (SELECT 1 FROM public.tenant_defaults WHERE plan = 'standard') THEN 'unsynced' ELSE 'standard' END
WHERE plan = 'demo';
--> statement-breakpoint
-- Whether anything was made in the workspace after the demo went in (false when it is not a demo workspace).
CREATE OR REPLACE FUNCTION public.demo_own_content(p_tenant uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenants t
    WHERE t.id = p_tenant AND t.demo_seeded_at IS NOT NULL AND (
      EXISTS (SELECT 1 FROM public.documents d WHERE d.tenant_id = t.id AND d.created_at > t.demo_seeded_at)
      OR EXISTS (SELECT 1 FROM public.versions v WHERE v.tenant_id = t.id AND v.created_at > t.demo_seeded_at)
    )
  );
$$;
--> statement-breakpoint
-- Whether the workspace is on a paid plan: one other than the default (Free) plan. No defaults (self-hosted): never.
CREATE OR REPLACE FUNCTION public.demo_on_paid_plan(p_tenant uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenants t, public.tenant_defaults d WHERE t.id = p_tenant AND t.plan <> d.plan
  );
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.wipe_demo_workspace(p_tenant uuid, p_purge boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_colleagues uuid[];
  v_table text;
BEGIN
  IF p_tenant IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'wipe_demo_workspace: not the current tenant';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant AND demo_seeded_at IS NOT NULL) THEN
    RAISE EXCEPTION 'wipe_demo_workspace: not a demo workspace';
  END IF;
  IF public.demo_on_paid_plan(p_tenant) THEN
    RAISE EXCEPTION 'wipe_demo_workspace: on a paid plan';
  END IF;
  IF p_purge AND public.demo_own_content(p_tenant) THEN
    RAISE EXCEPTION 'wipe_demo_workspace: has content of its own';
  END IF;

  SELECT coalesce(array_agg(u.id), '{}') INTO v_colleagues
  FROM public.memberships m JOIN public.users u ON u.id = m.user_id
  WHERE m.tenant_id = p_tenant AND u.email LIKE '%@demo.example' AND u.password_hash = '!';

  PERFORM set_config('session_replication_role', 'replica', true);
  FOR v_table IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
      AND (p_purge OR c.table_name NOT IN ('memberships', 'spaces'))
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE tenant_id = $1', v_table) USING p_tenant;
  END LOOP;
  IF p_purge THEN
    DELETE FROM public.tenants WHERE id = p_tenant;
  ELSE
    DELETE FROM public.spaces WHERE tenant_id = p_tenant AND kind <> 'inbox';
    DELETE FROM public.memberships WHERE tenant_id = p_tenant AND user_id = ANY(v_colleagues);
  END IF;
  DELETE FROM public.sessions WHERE user_id = ANY(v_colleagues);
  DELETE FROM public.users WHERE id = ANY(v_colleagues);
  PERFORM set_config('session_replication_role', 'origin', true);
END;
$$;
