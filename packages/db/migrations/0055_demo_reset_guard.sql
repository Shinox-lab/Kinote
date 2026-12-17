-- A reset no longer deletes pages or files someone added since the demo content went in: reset_demo_workspace is
-- refused while such a document is live (not archived). Edits to the demo's own pages may still be thrown away; a
-- purge keeps 0054's stricter check (any document or version since). Hand-written, following 0054's format.
CREATE OR REPLACE FUNCTION public.demo_own_documents(p_tenant uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenants t JOIN public.documents d ON d.tenant_id = t.id
    WHERE t.id = p_tenant AND t.demo_seeded_at IS NOT NULL AND d.created_at > t.demo_seeded_at AND d.archived_at IS NULL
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
  IF NOT p_purge AND public.demo_own_documents(p_tenant) THEN
    RAISE EXCEPTION 'wipe_demo_workspace: has pages of its own';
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
