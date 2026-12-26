-- The changes feed (kinote_changes): one row for each thing that happened to a page or file. Triggers write it, so no
-- code path can forget to. A row says what happened and to what; the feed reads titles and states where they live.
CREATE TABLE "document_changes" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The transaction that wrote it. Ids are given out before commit, so a slow transaction's row can turn up behind
  -- newer ones; the feed only reads transactions older than every one still running, in this order, and so skips none.
  "xid" xid8 DEFAULT pg_current_xact_id() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
  -- No reference: the row outlives an erased document.
  "document_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "type" text NOT NULL CHECK ("type" IN ('created', 'edited', 'renamed', 'moved', 'deleted', 'restored', 'state_changed')),
  "space_id" uuid NOT NULL,
  -- Set when it came from another space.
  "from_space_id" uuid,
  "version_id" uuid,
  "actor_type" text,
  "actor_id" uuid,
  "at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "document_changes_feed_idx" ON "document_changes" ("tenant_id", "xid", "id");
--> statement-breakpoint
ALTER TABLE public.document_changes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.document_changes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_policy ON public.document_changes
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
--> statement-breakpoint
CREATE FUNCTION public.record_document_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  -- The version saved by the same statement, whose authors made the change (a title typed on the page).
  v_version uuid;
  v_from uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO document_changes (tenant_id, document_id, kind, type, space_id, version_id, actor_type, actor_id)
    VALUES (NEW.tenant_id, NEW.id, NEW.kind, 'created', NEW.space_id, NEW.latest_version_id, NEW.created_by_type, NEW.created_by);
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO document_changes (tenant_id, document_id, kind, type, space_id)
    VALUES (OLD.tenant_id, OLD.id, OLD.kind, 'deleted', OLD.space_id);
    RETURN NULL;
  END IF;
  IF NEW.latest_version_id IS DISTINCT FROM OLD.latest_version_id THEN v_version := NEW.latest_version_id; END IF;
  IF NEW.space_id <> OLD.space_id THEN v_from := OLD.space_id; END IF;
  INSERT INTO document_changes (tenant_id, document_id, kind, type, space_id, from_space_id, version_id)
  SELECT NEW.tenant_id, NEW.id, NEW.kind, c.type, NEW.space_id, v_from, v_version
  FROM (VALUES
    (1, 'restored', OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL),
    (2, 'moved', NEW.space_id <> OLD.space_id OR NEW.parent_id IS DISTINCT FROM OLD.parent_id),
    (3, 'renamed', NEW.title <> OLD.title),
    (4, 'deleted', OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  ) AS c(n, type, happened)
  WHERE c.happened
  ORDER BY c.n;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER document_changes_made AFTER INSERT OR DELETE ON public.documents
  FOR EACH ROW EXECUTE FUNCTION public.record_document_change();
--> statement-breakpoint
CREATE TRIGGER document_changes_changed AFTER UPDATE ON public.documents
  FOR EACH ROW
  WHEN (
    NEW.title <> OLD.title OR NEW.space_id <> OLD.space_id OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
    OR (NEW.archived_at IS NULL) <> (OLD.archived_at IS NULL)
  )
  EXECUTE FUNCTION public.record_document_change();
--> statement-breakpoint
CREATE FUNCTION public.record_version_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO document_changes (tenant_id, document_id, kind, type, space_id, version_id)
  SELECT NEW.tenant_id, d.id, d.kind, CASE TG_OP WHEN 'INSERT' THEN 'edited' ELSE 'state_changed' END, d.space_id, NEW.id
  FROM documents d
  WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.document_id
    -- A document made with its first version is one change: created.
    AND NOT (TG_OP = 'INSERT' AND EXISTS (
      SELECT 1 FROM document_changes c
      WHERE c.tenant_id = NEW.tenant_id AND c.xid = pg_current_xact_id() AND c.document_id = d.id AND c.type = 'created'
    ));
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER document_changes_version_made AFTER INSERT ON public.versions
  FOR EACH ROW EXECUTE FUNCTION public.record_version_change();
--> statement-breakpoint
-- A version giving way to a newer one is part of that one's change.
CREATE TRIGGER document_changes_version_state AFTER UPDATE OF status ON public.versions
  FOR EACH ROW
  WHEN (NEW.status <> OLD.status AND NEW.status <> 'superseded')
  EXECUTE FUNCTION public.record_version_change();
--> statement-breakpoint
-- Who did it is known where the audit row is written, in the same transaction and after the change.
CREATE FUNCTION public.record_change_actor() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE document_changes
  SET actor_type = NEW.actor_type, actor_id = NEW.actor_id
  WHERE tenant_id = NEW.tenant_id AND xid = pg_current_xact_id() AND actor_id IS NULL
    AND CASE WHEN NEW.subject_type = 'version' THEN version_id = NEW.subject_id ELSE document_id = NEW.subject_id END;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Of a version's events only a person's decision: who wrote it is in version_contributors.
CREATE TRIGGER document_changes_actor AFTER INSERT ON public.audit_events
  FOR EACH ROW
  WHEN (NEW.subject_type IN ('page', 'file') OR NEW.type IN ('version.approved', 'version.rejected', 'version.retried'))
  EXECUTE FUNCTION public.record_change_actor();
--> statement-breakpoint
-- Clears rows a day after the last cursor that could need them has expired (90 days). The worker calls it with no
-- workspace set, so it runs as the owner. Answers how many went.
CREATE FUNCTION public.prune_document_changes() RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH gone AS (DELETE FROM public.document_changes WHERE at < now() - interval '91 days' RETURNING 1)
  SELECT count(*) FROM gone;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.prune_document_changes() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.prune_document_changes() TO kinote_app;
--> statement-breakpoint
-- Partner clients' pages are saved 20 seconds after typing stops, so the feed shows an edit within a minute. A delay
-- someone chose stays.
UPDATE public.spaces s SET quiet_seconds = 20
FROM public.partner_accounts a
WHERE s.id = a.space_id AND s.tenant_id = a.workspace_id AND s.quiet_seconds = 120;
