-- The control plane's listing says which partner opened a workspace (null: nobody's), so the console can put it on
-- the partner's plan. A partner's service user (an @partners.invalid address and no password: nobody can sign in as
-- it) is no owner to write to and takes no seat. A changed return type needs DROP first.
DROP FUNCTION public.cp_list_tenants(uuid, int);
--> statement-breakpoint
CREATE FUNCTION public.cp_list_tenants(p_after uuid, p_limit int)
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
           WHERE u.id = m.user_id AND u.email LIKE '%@partners.invalid' AND u.password_hash = '!'))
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
REVOKE ALL ON FUNCTION public.cp_list_tenants(uuid, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.cp_list_tenants(uuid, int) TO kinote_app;
