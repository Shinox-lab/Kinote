-- Two things for partner accounts: the Website folder gets a space of its own, which the client's people may read and
-- not change; and those people get a way in, by a link the partner asks for.

ALTER TABLE "partner_accounts" ADD COLUMN "website_space_id" uuid;
--> statement-breakpoint
-- Accounts opened earlier: the Website folder and everything under it moves to a new space. Page ids, texts and
-- search entries stay as they are; only the space they name changes.
DO $$
DECLARE
  a record;
  v_space uuid;
  v_name text;
  v_slug text;
  v_docs uuid[];
  v_table text;
BEGIN
  FOR a IN SELECT * FROM public.partner_accounts ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', a.workspace_id::text, true);
    v_name := 'Website';
    WHILE EXISTS (SELECT 1 FROM public.spaces WHERE tenant_id = a.workspace_id AND lower(name) = lower(v_name)) LOOP
      v_name := v_name || ' pages';
    END LOOP;
    v_slug := 'website';
    WHILE EXISTS (SELECT 1 FROM public.spaces WHERE tenant_id = a.workspace_id AND slug = v_slug) LOOP
      v_slug := v_slug || '-pages';
    END LOOP;
    INSERT INTO public.spaces (tenant_id, name, slug, kind, review_required, quiet_seconds, human_protection_seconds, allow_self_approval, created_by)
    SELECT tenant_id, v_name, v_slug, 'normal', review_required, quiet_seconds, human_protection_seconds, allow_self_approval, created_by
    FROM public.spaces WHERE tenant_id = a.workspace_id AND id = a.space_id
    RETURNING id INTO STRICT v_space;
    -- The account's key goes on editing there; anyone else who could read the pages still can.
    INSERT INTO public.space_grants (tenant_id, space_id, principal_type, principal_id, role)
    SELECT tenant_id, v_space, principal_type, principal_id,
           CASE WHEN principal_type = 'agent' AND principal_id = a.agent_id THEN 'editor' ELSE 'viewer' END
    FROM public.space_grants WHERE tenant_id = a.workspace_id AND space_id = a.space_id;

    WITH RECURSIVE tree AS (
      SELECT id FROM public.documents WHERE tenant_id = a.workspace_id AND id = (a.folders ->> 'website')::uuid
      UNION
      SELECT d.id FROM public.documents d JOIN tree t ON d.parent_id = t.id WHERE d.tenant_id = a.workspace_id AND d.space_id = a.space_id
    )
    SELECT array_agg(id) INTO v_docs FROM tree;
    UPDATE public.documents SET space_id = v_space, parent_id = CASE WHEN id = (a.folders ->> 'website')::uuid THEN NULL ELSE parent_id END
    WHERE tenant_id = a.workspace_id AND id = ANY (v_docs);
    FOREACH v_table IN ARRAY ARRAY['pages', 'chunks', 'page_cards', 'entity_mentions', 'entity_edges', 'suggestions'] LOOP
      EXECUTE format('UPDATE public.%I SET space_id = $1 WHERE tenant_id = $2 AND document_id = ANY ($3)', v_table)
        USING v_space, a.workspace_id, v_docs;
    END LOOP;
    UPDATE public.partner_accounts SET website_space_id = v_space WHERE id = a.id;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END;
$$;
--> statement-breakpoint
ALTER TABLE "partner_accounts" ALTER COLUMN "website_space_id" SET NOT NULL;
--> statement-breakpoint
-- The people a partner lets into one client's workspace. Each is a user made for that client alone (no password, an
-- address that cannot receive mail), never an account someone already has. Global like the other partner tables.
CREATE TABLE "partner_people" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "partner_accounts"("id"),
  -- The partner's own id for the person; never an email address.
  "person_ref" text NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_sign_in_at" timestamp with time zone,
  -- Set when the partner takes their access away; a new sign-in link gives it back.
  "removed_at" timestamp with time zone,
  CONSTRAINT "partner_people_ref_unique" UNIQUE ("account_id", "person_ref"),
  CONSTRAINT "partner_people_user_unique" UNIQUE ("user_id")
);
--> statement-breakpoint
CREATE TABLE "partner_sign_in_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "person_id" uuid NOT NULL REFERENCES "partner_people"("id") ON DELETE CASCADE,
  -- Only the SHA-256 of the link's secret is kept.
  "token_hash" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "partner_sign_in_links_token_hash_unique" UNIQUE ("token_hash")
);
--> statement-breakpoint
CREATE INDEX "partner_sign_in_links_person_idx" ON "partner_sign_in_links" ("person_id");
--> statement-breakpoint
-- A session opened by such a link ends at its expiry; it is never renewed by use.
ALTER TABLE "sessions" ADD COLUMN "renews" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
-- As in 0063, and now also the people made for this account: their links, sessions and users. Other users stay.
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
  DELETE FROM public.sessions WHERE user_id = ANY (v_users);
  DELETE FROM public.users WHERE id = ANY (v_users);
  DELETE FROM public.partner_accounts WHERE workspace_id = p_tenant;
  DELETE FROM public.tenants WHERE id = p_tenant;
  PERFORM set_config('session_replication_role', 'origin', true);
END;
$$;
