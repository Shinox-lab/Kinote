-- A login of their own (email and password) for a person a partner let in, when the partner says they may have one.
ALTER TABLE "partner_people" ADD COLUMN "own_login_allowed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- What they asked for and have not confirmed. It moves to their user row once the emailed link is opened with the
-- password; until then that row still has no password and no real address.
ALTER TABLE "partner_people" ADD COLUMN "pending_email" text;
--> statement-breakpoint
ALTER TABLE "partner_people" ADD COLUMN "pending_password_hash" text;
--> statement-breakpoint
-- Only the SHA-256 of the link's secret is kept.
ALTER TABLE "partner_people" ADD COLUMN "pending_token_hash" text;
--> statement-breakpoint
ALTER TABLE "partner_people" ADD COLUMN "pending_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "partner_people" ADD CONSTRAINT "partner_people_pending_token_unique" UNIQUE ("pending_token_hash");
--> statement-breakpoint
-- As in 0062. A partner's people take no seat with a password either, so they are known by their row, not by having none.
CREATE OR REPLACE FUNCTION public.cp_list_tenants(p_after uuid, p_limit int)
RETURNS TABLE (id uuid, slug text, name text, plan text, created_at timestamptz, deleted_at timestamptz, owner_email text, seats int, billing_state text, manage_url text, partner text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT t.id, t.slug, t.name, t.plan, t.created_at, t.deleted_at,
    (SELECT u.email FROM public.memberships m JOIN public.users u ON u.id = m.user_id
       WHERE m.tenant_id = t.id AND m.role = 'owner'
         AND NOT (u.email LIKE '%@partners.invalid' AND u.password_hash = '!')
       ORDER BY m.created_at, m.user_id LIMIT 1),
    ((SELECT count(*) FROM public.memberships m WHERE m.tenant_id = t.id AND m.role <> 'viewer'
         AND NOT EXISTS (SELECT 1 FROM public.users u
           WHERE u.id = m.user_id AND u.email LIKE '%@partners.invalid' AND u.password_hash = '!')
         AND NOT EXISTS (SELECT 1 FROM public.partner_people pp WHERE pp.user_id = m.user_id))
      + (SELECT count(*) FROM public.invitations i WHERE i.tenant_id = t.id AND i.role <> 'viewer'
           AND i.accepted_at IS NULL AND i.expires_at > now()))::int,
    COALESCE(b.state, 'ok'),
    b.manage_url,
    (SELECT p.key FROM public.partner_accounts pa JOIN public.partners p ON p.id = pa.partner_id
       WHERE pa.workspace_id = t.id)
  FROM public.tenants t
  LEFT JOIN public.tenant_billing b ON b.tenant_id = t.id
  WHERE p_after IS NULL
     OR (t.created_at, t.id) > (SELECT a.created_at, a.id FROM public.tenants a WHERE a.id = p_after)
  ORDER BY t.created_at, t.id
  LIMIT p_limit;
$$;
--> statement-breakpoint
-- As in 0066, and now also the password links of those people.
CREATE OR REPLACE FUNCTION public.purge_partner_workspace(p_tenant uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_table text;
  v_users uuid[];
BEGIN
  PERFORM public.assert_partner_purge_due(p_tenant);
  SELECT array_agg(pp.user_id) INTO v_users
  FROM public.partner_people pp JOIN public.partner_accounts pa ON pa.id = pp.account_id WHERE pa.workspace_id = p_tenant;

  PERFORM set_config('session_replication_role', 'replica', true);
  FOR v_table IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE tenant_id = $1', v_table) USING p_tenant;
  END LOOP;
  -- Triggers are off, so nothing cascades: each table is named.
  DELETE FROM public.partner_sign_in_links WHERE person_id IN (SELECT id FROM public.partner_people WHERE user_id = ANY (v_users));
  DELETE FROM public.partner_people WHERE user_id = ANY (v_users);
  DELETE FROM public.email_tokens WHERE user_id = ANY (v_users);
  DELETE FROM public.sessions WHERE user_id = ANY (v_users);
  DELETE FROM public.users WHERE id = ANY (v_users);
  DELETE FROM public.partner_accounts WHERE workspace_id = p_tenant;
  DELETE FROM public.tenants WHERE id = p_tenant;
  PERFORM set_config('session_replication_role', 'origin', true);
END;
$$;
