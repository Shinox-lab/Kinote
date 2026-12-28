-- Moving a page to another space takes everything inside it along, which reads a page's children and rewrites each
-- one's search entries: neither had an index to find them by.
CREATE INDEX "documents_parent_idx" ON "documents" USING btree ("tenant_id","parent_id");--> statement-breakpoint
CREATE INDEX "chunks_document_idx" ON "chunks" USING btree ("tenant_id","document_id");
