-- A demo reset empties the workspace's content, not its account: its plan limits (tenant_limits), the credits it used
-- and bought this period and their record (tenant_usage, usage_events, credit_topups), its billing state
-- (tenant_billing) and its audit log (audit_events) now stay. Before, a reset deleted them, which left a Free workspace
-- with no limits and its usage at zero. tenant_storage still goes: it counts the file bytes, and the files go (the
-- seed's uploads count again). A purge still deletes everything. wipe_demo_workspace as in 0055 but for that list.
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
  -- Held to the end: a page being written now (its insert takes a key share on the tenant row) is waited for and seen
  -- by the checks below, and none can be written until the wipe is done.
  PERFORM 1 FROM public.tenants WHERE id = p_tenant FOR UPDATE;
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
      AND (p_purge OR c.table_name NOT IN ('memberships', 'spaces', 'tenant_limits', 'tenant_usage', 'usage_events',
        'credit_topups', 'tenant_billing', 'audit_events'))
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
