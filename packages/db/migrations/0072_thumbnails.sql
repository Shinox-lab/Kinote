-- Whether small pictures of a file version are in storage beside it. NULL: not tried yet (every picture and PDF from
-- before, and one whose turn has not come). 'none': none can be made, or the file is of a type that has none.
ALTER TABLE "versions" ADD COLUMN "thumbnail" text;
--> statement-breakpoint
ALTER TABLE "versions" ADD CONSTRAINT "versions_thumbnail_check" CHECK ("thumbnail" IN ('ready', 'none')) NOT VALID;
--> statement-breakpoint
CREATE INDEX "versions_no_thumbnail_idx" ON "versions" USING btree ("created_at" DESC)
  WHERE "thumbnail" IS NULL AND "mime_type" IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf');
--> statement-breakpoint
-- The newest of them in every workspace, for the worker, which has no workspace of its own. Ids only. One from the last
-- ten minutes has a job of its own.
CREATE FUNCTION public.versions_without_thumbnail(most integer)
RETURNS TABLE (tenant_id uuid, version_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT v.tenant_id, v.id FROM public.versions v
  WHERE v.thumbnail IS NULL AND v.mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf')
    AND v.created_at < now() - interval '10 minutes'
  ORDER BY v.created_at DESC
  LIMIT least(most, 50);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.versions_without_thumbnail(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.versions_without_thumbnail(integer) TO kinote_app;
