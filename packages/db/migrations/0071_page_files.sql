-- Which files each page shows in its text, so that "where is this file used" need not open every page. Written with
-- the page. `file_id` has no reference: a page may name a file that was erased, or that never was.
CREATE TABLE "page_files" (
  "tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
  "page_id" uuid NOT NULL REFERENCES "public"."documents"("id") ON DELETE CASCADE,
  "file_id" uuid NOT NULL,
  PRIMARY KEY ("page_id", "file_id")
);
--> statement-breakpoint
CREATE INDEX "page_files_file_idx" ON "page_files" USING btree ("tenant_id", "file_id");
--> statement-breakpoint
ALTER TABLE public.page_files ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.page_files FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation_policy ON public.page_files
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
--> statement-breakpoint
-- When a page's list was made. One older than the page (saved by a server that does not keep the list) is made again.
ALTER TABLE "pages" ADD COLUMN "files_listed_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX "pages_files_unlisted_idx" ON "pages" USING btree ("tenant_id") WHERE "files_listed_at" IS NULL OR "files_listed_at" < "live_updated_at";
--> statement-breakpoint
-- The workspaces with such pages, for the worker, which has no workspace of its own. Ids only.
CREATE FUNCTION public.tenants_with_unlisted_pages()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT p.tenant_id FROM public.pages p WHERE p.files_listed_at IS NULL OR p.files_listed_at < p.live_updated_at;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tenants_with_unlisted_pages() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.tenants_with_unlisted_pages() TO kinote_app;
