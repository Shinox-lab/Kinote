import { expect } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { chunks, documents, getDb, pages, partnerAccounts, partners, versions, withTenantTx } from '@kinote/db';
import { InMemoryObjectStorage } from '@kinote/shared';
import { DeterministicEmbeddingProvider, DeterministicPlacementModel, FakeExtractor, takePageSnapshot } from '@kinote/core';
import type { ContentsItem, ContentsResponse } from '@kinote/contracts';
import { runPendingJobsForTenant } from '../../../worker/src/runner.js';
import { bootstrapTenant, buildTestApp, signUpMember } from './testkit.js';
import { uploadRequest } from './multipart.js';

export type Headers = Record<string, string>;
type Role = 'viewer' | 'editor' | 'reviewer' | 'admin';

/** A workspace to try the drive in: an open space, one that needs review, and a third; pages, files and people. */
export async function driveWorld(opts: Parameters<typeof buildTestApp>[0] = {}) {
  const storage = new InMemoryObjectStorage();
  const embeddingProvider = new DeterministicEmbeddingProvider();
  const app = buildTestApp({ storage, embeddingProvider, ...opts });
  const { tenant, owner, headers, inboxSpace } = await bootstrapTenant(app, { name: 'Care Co', slug: 'care-co' });
  const call = (h: Headers, method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, headers: h, ...(payload === undefined ? {} : { payload: payload as never }) });
  const ok = async (res: Awaited<ReturnType<typeof call>>) => {
    expect(res.statusCode, res.body).toBeLessThan(300);
    return res.json();
  };
  const space = async (name: string, review = false) =>
    (await ok(await call(headers, 'POST', '/api/v1/spaces', { name, slug: name.toLowerCase(), review_required: review }))).id as string;
  const docs = await space('Docs');
  const more = await space('More');
  const strict = await space('Strict', true);

  const run = () => runPendingJobsForTenant(tenant.id, { storage, extractor: new FakeExtractor(), embeddingProvider, placementModel: new DeterministicPlacementModel() });
  let n = 0;
  /** A page (a folder when nothing is written on it), saved and searchable, or waiting where review is needed. */
  async function page(spaceId: string, title: string, parentId: string | null = null, text = '', by: Headers = headers): Promise<string> {
    const { id } = await ok(await call(by, 'POST', '/api/v1/pages', { space_id: spaceId, parent_id: parentId, title, slug: `p-${++n}`, markdown: text }));
    if (text) {
      await takePageSnapshot({ tenantId: tenant.id, pageId: id, reason: 'quiet', actorType: 'user', actorId: owner.userId, manual: false });
      await run();
    }
    return id;
  }
  async function upload(spaceId: string, name: string, parentId: string | null = null, data = `Words of ${name} ${++n}.`, by: Headers = headers) {
    const res = await ok(await app.inject(uploadRequest('/api/v1/files', by, { name, data }, { space_id: spaceId, ...(parentId ? { parent_id: parentId } : {}) })));
    await run();
    return res.document.id as string;
  }
  async function person(roles: Record<string, Role>, tenantRole: 'member' | 'admin' | 'viewer' = 'member') {
    const p = await signUpMember(app, tenant.id, tenantRole);
    for (const [spaceId, role] of Object.entries(roles)) await ok(await call(headers, 'POST', `/api/v1/spaces/${spaceId}/grants`, { principal_type: 'user', principal_id: p.userId, role }));
    return p;
  }
  const contents = async (spaceId: string, parentId: string | null = null, by: Headers = headers): Promise<ContentsResponse> =>
    ok(await call(by, 'GET', `/api/v1/spaces/${spaceId}/contents${parentId ? `?parent=${parentId}` : ''}`));
  const named = async (title: string, spaceId: string, parentId: string | null = null, by: Headers = headers): Promise<ContentsItem> => {
    const item = (await contents(spaceId, parentId, by)).items.find((i) => i.title === title);
    if (!item) throw new Error(`${title} is not there`);
    return item;
  };
  const titles = async (spaceId: string, parentId: string | null = null, by: Headers = headers) => (await contents(spaceId, parentId, by)).items.map((i) => i.title).sort();
  const stored = (id: string) =>
    withTenantTx(tenant.id, async (tx) => ({
      doc: (await tx.select().from(documents).where(eq(documents.id, id)))[0]!,
      page: (await tx.select().from(pages).where(eq(pages.documentId, id)))[0],
      versions: await tx.select().from(versions).where(eq(versions.documentId, id)).orderBy(desc(versions.number)),
      chunks: (await tx.select({ id: chunks.id }).from(chunks).where(and(eq(chunks.tenantId, tenant.id), eq(chunks.documentId, id)))).length,
    }));
  /** Makes a page a partner's folder, which people cannot rename, move or delete. */
  async function fix(pageId: string) {
    const [partner] = await getDb().insert(partners).values({ key: `p-${pageId.slice(0, 8)}`, name: 'P', serviceUserId: owner.userId }).returning();
    await getDb().insert(partnerAccounts).values({
      partnerId: partner!.id, externalId: pageId, workspaceId: tenant.id, spaceId: docs, websiteSpaceId: docs, internalSpaceId: docs, agentId: owner.userId,
      folders: { website: pageId } as never, templateKey: 'salon', templateVersion: 1,
    });
  }
  return { app, storage, tenant, owner, headers, inbox: inboxSpace.id, docs, more, strict, call, ok, space, page, upload, person, run, contents, named, titles, stored, fix };
}
export type DriveWorld = Awaited<ReturnType<typeof driveWorld>>;
