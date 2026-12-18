import { describe, test, expect } from 'vitest';
import { ExportManifestSchema, ExportSchema, AuditEventTypeSchema, EXPORT_TTL_DAYS } from '../src/index.js';

const manifest = {
  kinote_export: 1,
  exported_at: '2026-12-18T10:00:00.000Z',
  workspace: { id: '00000000-0000-4000-8000-000000000001', name: 'Acme', slug: 'acme' },
  exported_by: { id: '00000000-0000-4000-8000-000000000002', name: 'Dana' },
  spaces: [{ id: '00000000-0000-4000-8000-000000000003', name: 'Eng', folder: 'Eng', kind: 'normal' }],
  documents: [
    {
      id: '00000000-0000-4000-8000-000000000004', kind: 'page', space_id: '00000000-0000-4000-8000-000000000003',
      parent_id: null, title: 'Onboarding', path: 'Eng/Onboarding.md', status: 'indexed',
      created: '2026-03-02T10:14:00.000Z', updated: '2026-11-30T08:01:00.000Z',
    },
  ],
  collections: [],
  members: [{ name: 'Dana', email: 'dana@example.com', role: 'owner' }],
  unresolved_links: [],
  warnings: [],
};

/** The export's manifest is the format our importer will read back: it is a contract. */
describe('export contracts', () => {
  test('ExportManifestSchema parses a minimal manifest', () => {
    expect(ExportManifestSchema.parse(manifest).documents[0]!.path).toBe('Eng/Onboarding.md');
  });

  test('rejects kinote_export: 2', () => {
    expect(ExportManifestSchema.safeParse({ ...manifest, kinote_export: 2 }).success).toBe(false);
  });

  test('ExportSchema parses a ready export', () => {
    const view = ExportSchema.parse({
      id: '00000000-0000-4000-8000-000000000005', status: 'ready',
      requested_by: { id: '00000000-0000-4000-8000-000000000002', name: 'Dana' },
      progress: { done: 3, total: 3 }, size_bytes: 1024, error: null,
      created_at: '2026-12-18T10:00:00.000Z', finished_at: '2026-12-18T10:01:00.000Z', expires_at: '2026-12-25T10:01:00.000Z',
    });
    expect(view.status).toBe('ready');
    expect(EXPORT_TTL_DAYS).toBe(7);
  });

  test('audit has export events', () => {
    expect(AuditEventTypeSchema.safeParse('export.started').success).toBe(true);
    expect(AuditEventTypeSchema.safeParse('export.downloaded').success).toBe(true);
  });
});
