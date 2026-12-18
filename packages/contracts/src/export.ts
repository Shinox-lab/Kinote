import { z } from 'zod';
import { FIELD_TYPES } from './collections.js';

/** The `kinote_export` value of every manifest this code writes; the importer refuses others. */
export const EXPORT_FORMAT_VERSION = 1;
/** Days a finished export can be downloaded before its zip is deleted. */
export const EXPORT_TTL_DAYS = 7;

export const ExportStatusSchema = z.enum(['queued', 'running', 'ready', 'failed', 'expired']);
export type ExportStatus = z.infer<typeof ExportStatusSchema>;

/** One workspace export as the console sees it. */
export const ExportSchema = z.object({
  id: z.string().uuid(),
  status: ExportStatusSchema,
  requested_by: z.object({ id: z.string().uuid(), name: z.string() }),
  progress: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  size_bytes: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  finished_at: z.string().nullable(),
  expires_at: z.string().nullable(),
});
export type ExportView = z.infer<typeof ExportSchema>;

export const ExportListSchema = z.object({ exports: z.array(ExportSchema) });

/** A short-lived signed link to a ready export's zip (the admin who started it). */
export const ExportLinkSchema = z.object({ url: z.string(), expires_at: z.string() });

/**
 * `manifest.json` at the top of an export zip: every space and document with
 * its path in the zip, the collections' fields, and what was left out. Kinote's
 * importer reads this; other tools ignore it.
 */
export const ExportManifestSchema = z.object({
  kinote_export: z.literal(EXPORT_FORMAT_VERSION),
  exported_at: z.string(),
  workspace: z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() }),
  exported_by: z.object({ id: z.string().uuid(), name: z.string() }),
  spaces: z.array(
    z.object({ id: z.string().uuid(), name: z.string(), folder: z.string(), kind: z.enum(['normal', 'inbox']) })
  ),
  documents: z.array(
    z.object({
      id: z.string().uuid(),
      kind: z.enum(['page', 'file']),
      space_id: z.string().uuid(),
      parent_id: z.string().uuid().nullable(),
      title: z.string(),
      path: z.string(),
      status: z.string(),
      created: z.string(),
      updated: z.string(),
      mime_type: z.string().optional(),
      size_bytes: z.number().int().nonnegative().optional(),
      collection: z.literal(true).optional(),
    })
  ),
  collections: z.array(
    z.object({
      id: z.string().uuid(),
      fields: z.array(
        z.object({ id: z.string().uuid(), name: z.string(), type: z.enum(FIELD_TYPES), options: z.record(z.unknown()) })
      ),
    })
  ),
  members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
  unresolved_links: z.array(z.object({ from_id: z.string().uuid(), target_id: z.string(), text: z.string() })),
  warnings: z.array(z.object({ document_id: z.string().uuid().nullable(), message: z.string() })),
});
export type ExportManifest = z.infer<typeof ExportManifestSchema>;
