-- The drive. Whether a page has anything on it (one without is a plain folder): null until someone has looked.
ALTER TABLE "pages" ADD COLUMN "has_text" boolean;
--> statement-breakpoint
-- Which delete took a document: the id of the item that was deleted, on it and on everything inside it that went along.
-- Null on what was deleted before this.
ALTER TABLE "documents" ADD COLUMN "trash_id" uuid;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "trashed_by_type" text;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "trashed_by" uuid;
--> statement-breakpoint
-- The state a version was in when deleting or emptying its document took it out of search; null when a reviewer did.
ALTER TABLE "versions" ADD COLUMN "withdrawn_from" text;
--> statement-breakpoint
-- Trash, newest first.
CREATE INDEX "documents_trash_idx" ON "documents" USING btree ("tenant_id","archived_at") WHERE "archived_at" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "documents_trash_id_idx" ON "documents" USING btree ("tenant_id","trash_id") WHERE "trash_id" IS NOT NULL;
