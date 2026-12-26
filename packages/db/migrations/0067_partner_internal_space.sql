-- Every partner account gets a third space, Internal: the client's people write there, and the account's key has no
-- role in it, so nothing there reaches the partner's program.
ALTER TABLE "partner_accounts" ADD COLUMN "internal_space_id" uuid;
--> statement-breakpoint
DO $$
DECLARE
  a record;
  v_space uuid;
  v_name text;
  v_slug text;
BEGIN
  FOR a IN SELECT * FROM public.partner_accounts ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', a.workspace_id::text, true);
    v_name := 'Internal';
    WHILE EXISTS (SELECT 1 FROM public.spaces WHERE tenant_id = a.workspace_id AND lower(name) = lower(v_name)) LOOP
      v_name := v_name || ' pages';
    END LOOP;
    v_slug := 'internal';
    WHILE EXISTS (SELECT 1 FROM public.spaces WHERE tenant_id = a.workspace_id AND slug = v_slug) LOOP
      v_slug := v_slug || '-pages';
    END LOOP;
    INSERT INTO public.spaces (tenant_id, name, slug, kind, review_required, quiet_seconds, human_protection_seconds, allow_self_approval, created_by)
    SELECT tenant_id, v_name, v_slug, 'normal', review_required, quiet_seconds, human_protection_seconds, allow_self_approval, created_by
    FROM public.spaces WHERE tenant_id = a.workspace_id AND id = a.space_id
    RETURNING id INTO STRICT v_space;
    -- Only the people the partner let in and who still have the client's space. Never a key, whatever it can read.
    INSERT INTO public.space_grants (tenant_id, space_id, principal_type, principal_id, role)
    SELECT g.tenant_id, v_space, g.principal_type, g.principal_id, g.role
    FROM public.space_grants g
    JOIN public.partner_people p ON p.user_id = g.principal_id AND p.account_id = a.id AND p.removed_at IS NULL
    WHERE g.tenant_id = a.workspace_id AND g.space_id = a.space_id AND g.principal_type = 'user';
    UPDATE public.partner_accounts SET internal_space_id = v_space WHERE id = a.id;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END;
$$;
--> statement-breakpoint
ALTER TABLE "partner_accounts" ALTER COLUMN "internal_space_id" SET NOT NULL;
