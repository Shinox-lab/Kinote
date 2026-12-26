-- The caller's own name for a page it creates (kinote_create `client_ref`), so a retried create answers the page the
-- first call made instead of making a second one. Unique per creator; empty for every page made without one.
ALTER TABLE "documents" ADD COLUMN "client_ref" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "documents_client_ref_idx" ON "documents" ("tenant_id", "created_by", "client_ref") WHERE "client_ref" IS NOT NULL;
