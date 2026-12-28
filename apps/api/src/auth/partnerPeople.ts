import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '@kinote/contracts';
import { getDb, partnerPersonOf } from '@kinote/db';

/**
 * What a person let in by a partner may call: reading, writing and uploading in their own workspace. Everything else
 * answers `forbidden`, so an address added later is closed to them until it is put here. Left out on purpose: members,
 * groups, keys and connections, other workspaces, the plan and its use, exports, spaces' settings, their own name, and
 * Capture, which could file their words where the partner does not look.
 */
export const ALLOWED_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/v1/me',
  'POST /api/v1/auth/sign-out',
  'POST /api/v1/auth/sign-out-all',
  // A login of their own: asking for one, and changing its password (which takes the current one).
  'POST /api/v1/auth/own-login',
  'POST /api/v1/auth/password',
  // Finding and reading.
  'GET /api/v1/spaces',
  'GET /api/v1/spaces/:id',
  'GET /api/v1/spaces/:id/tree',
  'GET /api/v1/spaces/:id/archived',
  'GET /api/v1/spaces/:id/contents',
  'POST /api/v1/contents/move',
  'POST /api/v1/contents/folders',
  'POST /api/v1/contents/trash',
  'POST /api/v1/contents/zip',
  'POST /api/v1/contents/used-on',
  'GET /api/v1/needs-place',
  'GET /api/v1/trash',
  'POST /api/v1/trash/restore',
  'GET /api/v1/recent',
  'GET /api/v1/updates',
  'GET /api/v1/attention',
  'GET /api/v1/link-targets',
  'GET /api/v1/find',
  'GET /api/v1/documents/titles',
  'POST /api/v1/search',
  'POST /api/v1/ask',
  // Pages.
  'POST /api/v1/pages',
  'GET /api/v1/pages/:id',
  'PATCH /api/v1/pages/:id',
  'GET /api/v1/pages/:id/changes',
  'GET /api/v1/pages/:id/compare',
  'GET /api/v1/pages/:id/connections',
  'GET /api/v1/pages/:id/capture-changes',
  'GET /api/v1/pages/:id/drawings/:drawingId',
  'GET /api/v1/pages/:id/suggestions',
  'GET /api/v1/pages/:id/versions',
  'POST /api/v1/pages/:id/archive',
  'POST /api/v1/pages/:id/collab-token',
  'POST /api/v1/pages/:id/move',
  'POST /api/v1/pages/:id/restore',
  'POST /api/v1/pages/:id/snapshot',
  'POST /api/v1/pages/:id/versions/:n/restore',
  'POST /api/v1/suggestions/:id/accept',
  'POST /api/v1/suggestions/:id/decline',
  // A page's versions and a file's.
  'GET /api/v1/versions/:id',
  'GET /api/v1/versions/:id/diff',
  'GET /api/v1/versions/:id/file',
  'GET /api/v1/versions/:id/text',
  'GET /api/v1/versions/:id/thumbnail',
  'POST /api/v1/versions/:id/media-url',
  'POST /api/v1/versions/:id/retry',
  // Files.
  'POST /api/v1/files',
  'GET /api/v1/files/:id',
  'PATCH /api/v1/files/:id',
  'GET /api/v1/files/:id/versions',
  'POST /api/v1/files/:id/versions',
  'POST /api/v1/files/:id/versions/:n/restore',
  'POST /api/v1/files/:id/archive',
  'POST /api/v1/files/:id/move',
  'POST /api/v1/files/:id/restore',
  // Collections.
  'GET /api/v1/collections',
  'GET /api/v1/collections/:id',
  'GET /api/v1/collections/:id/fields/:fieldId/usage',
  'POST /api/v1/pages/:id/collection',
  'DELETE /api/v1/pages/:id/collection',
  'PATCH /api/v1/pages/:id/fields',
  'POST /api/v1/collections/:id/fields',
  'PATCH /api/v1/collections/:id/fields/:fieldId',
  'DELETE /api/v1/collections/:id/fields/:fieldId',
  'POST /api/v1/collections/:id/rows',
  // Comments, and what they tell a person about.
  'GET /api/v1/pages/:id/threads',
  'POST /api/v1/pages/:id/threads',
  'POST /api/v1/threads/:id/comments',
  'POST /api/v1/threads/:id/resolve',
  'POST /api/v1/threads/:id/unresolve',
  'DELETE /api/v1/threads/:id',
  'PATCH /api/v1/comments/:id',
  'DELETE /api/v1/comments/:id',
  'GET /api/v1/mentionable',
  'GET /api/v1/mentionable/groups',
  'GET /api/v1/notifications',
  'POST /api/v1/notifications/read',
]);

declare module 'fastify' {
  interface FastifyInstance {
    /** Every address that takes a person's session, as [method, address]. */
    signedInRoutes: Array<[string, string]>;
  }
}

/** Keeps the list of addresses a signed-in person can call. Must run before any route is registered. */
export function listSignedInRoutes(app: FastifyInstance): void {
  app.decorate('signedInRoutes', []);
  app.addHook('onRoute', (route) => {
    const mode = route.config?.auth ?? 'tenant';
    if (mode !== 'session' && mode !== 'tenant') return;
    for (const method of [route.method].flat()) {
      if (method !== 'HEAD' && method !== 'OPTIONS') app.signedInRoutes.push([method, route.url]);
    }
  });
}

/** Refuses (`forbidden`) a person let in by a partner anything outside ALLOWED_ROUTES; everyone else passes. */
export async function refusePartnerPeople(req: FastifyRequest): Promise<void> {
  if (!req.authSession || ALLOWED_ROUTES.has(`${req.method === 'HEAD' ? 'GET' : req.method} ${req.routeOptions.url}`)) return;
  if (await partnerPersonOf(getDb(), req.authSession.userId)) throw new AppError('forbidden');
}
