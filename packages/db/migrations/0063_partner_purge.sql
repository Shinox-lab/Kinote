-- Whether a partner account may be erased, in one place: the current workspace is a partner's, closed 30 days ago or
-- more by the database's own clock, and still deleted for its members. Raises 'not due' otherwise. Both rows stay
-- locked until the caller's transaction ends, so the answer cannot change under it: the worker asks before it deletes
-- the stored files (apps/worker/src/partnerPurge.ts), and the erase below asks again.
CREATE FUNCTION public.assert_partner_purge_due(p_tenant uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_tenant IS NULL OR p_tenant IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'purge_partner_workspace: not the current tenant';
  END IF;
  PERFORM 1 FROM public.partner_accounts WHERE workspace_id = p_tenant FOR UPDATE;
  PERFORM 1 FROM public.tenants WHERE id = p_tenant FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM public.partner_accounts a JOIN public.tenants t ON t.id = a.workspace_id
    WHERE a.workspace_id = p_tenant AND a.closed_at <= now() - interval '30 days' AND t.deleted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'purge_partner_workspace: not due';
  END IF;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.assert_partner_purge_due(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.assert_partner_purge_due(uuid) TO kinote_app;
--> statement-breakpoint
-- Erases one partner account that is due (above): every row of its workspace, the account row and the workspace
-- itself. Following wipe_demo_workspace (0056). Users stay: they may belong to other workspaces, and the partner's
-- service user owns the rest of its accounts.
CREATE FUNCTION public.purge_partner_workspace(p_tenant uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_table text;
BEGIN
  PERFORM public.assert_partner_purge_due(p_tenant);

  PERFORM set_config('session_replication_role', 'replica', true);
  FOR v_table IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE tenant_id = $1', v_table) USING p_tenant;
  END LOOP;
  DELETE FROM public.partner_accounts WHERE workspace_id = p_tenant;
  DELETE FROM public.tenants WHERE id = p_tenant;
  PERFORM set_config('session_replication_role', 'origin', true);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.purge_partner_workspace(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.purge_partner_workspace(uuid) TO kinote_app;
