// A page takes what is inside it along: moving one to another space must leave nothing readable in the old one.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import {
  auditEvents,
  chunks,
  documents,
  entityMentions,
  getDb,
  pageCards,
  pages,
  partnerAccounts,
  spaceGrants,
  spaces,
  suggestions,
  versions,
  withTenantTx,
} from '@kinote/db';
import { DeterministicEmbeddingProvider, DeterministicPlacementModel, buildPageCard, extractVersionEntities, type Actor } from '@kinote/core';
import { archivePage, getPageDetails, movePage, restorePage } from '../src/routes/pages.js';
import { addSpace, indexPageVersion, indexedFile, seedTenant, type World } from '../../../packages/core/test/fixtures/placementSeed.js';
import { makePartner } from './support/partnerkit.js';
import { useTestDb } from './support/testkit.js';

const model = new DeterministicPlacementModel();
const embedder = new DeterministicEmbeddingProvider();

describe('moving a page that has things inside it', () => {
  useTestDb();
  let w: World;
  let from: string;
  let to: string;

  const tx = <T,>(fn: Parameters<typeof withTenantTx<T>>[1]) => withTenantTx(w.tenantId, fn);
  const docs = async () =>
    Object.fromEntries((await tx((t) => t.select().from(documents))).map((d) => [d.title, d]));
  /** An indexed page with its `pages` row, under `parentId`. */
  async function page(title: string, spaceId: string, parentId: string | null = null, slug = title.toLowerCase()) {
    const p = await indexPageVersion(w, spaceId, title, `Aisha Rahman owns ${title}.`);
    await tx(async (t) => {
      await t.update(documents).set({ parentId }).where(eq(documents.id, p.documentId));
      await t.insert(pages).values({ documentId: p.documentId, tenantId: w.tenantId, spaceId, slug, ydocState: Buffer.from([0, 0]) });
    });
    return p;
  }
  async function file(title: string, spaceId: string, parentId: string | null) {
    const f = await indexedFile(w, spaceId, title, `Aisha Rahman owns ${title}.`);
    await tx((t) => t.update(documents).set({ parentId, publishedVersionId: f.versionId }).where(eq(documents.id, f.documentId)));
    return f;
  }
  async function member(roles: Record<string, 'viewer' | 'editor'>): Promise<Actor> {
    const id = randomUUID();
    await tx((t) =>
      t.insert(spaceGrants).values(
        Object.entries(roles).map(([spaceId, role]) => ({ tenantId: w.tenantId, spaceId, principalType: 'user' as const, principalId: id, role }))
      )
    );
    return { tenantId: w.tenantId, principalType: 'user', principalId: id, tenantRole: 'member' };
  }

  beforeEach(async () => {
    w = await seedTenant();
    from = await addSpace(w);
    to = await addSpace(w);
  });

  it('takes every page and file below it, at any depth, out of the old space', async () => {
    const folder = await page('Folder', from);
    const sub = await page('Sub', from, folder.documentId);
    const deep = await file('Deep', from, sub.documentId);
    const beside = await page('Beside', from);
    await buildPageCard({ tenantId: w.tenantId, versionId: sub.versionId }, model, embedder);
    await extractVersionEntities({ tenantId: w.tenantId, versionId: deep.versionId }, model, embedder);
    const reader = await member({ [from]: 'viewer' });
    expect((await getPageDetails(reader, sub.documentId)).title).toBe('Sub');

    await movePage(w.actor, folder.documentId, { target_space_id: to });

    const now = await docs();
    expect([now.Folder.spaceId, now.Sub.spaceId, now.Deep.spaceId, now.Beside.spaceId]).toEqual([to, to, to, from]);
    // The arrangement inside is kept.
    expect([now.Sub.parentId, now.Deep.parentId]).toEqual([folder.documentId, sub.documentId]);
    const moved = [folder.documentId, sub.documentId, deep.documentId];
    await tx(async (t) => {
      const spacesOf = async (rows: Promise<Array<{ s: string }>>) => [...new Set((await rows).map((r) => r.s))];
      expect(await spacesOf(t.select({ s: chunks.spaceId }).from(chunks).where(inArray(chunks.documentId, moved)))).toEqual([to]);
      expect(await spacesOf(t.select({ s: pages.spaceId }).from(pages).where(inArray(pages.documentId, moved)))).toEqual([to]);
      expect(await spacesOf(t.select({ s: pageCards.spaceId }).from(pageCards))).toEqual([to]);
      expect(await spacesOf(t.select({ s: entityMentions.spaceId }).from(entityMentions))).toEqual([to]);
      expect(await spacesOf(t.select({ s: chunks.spaceId }).from(chunks).where(eq(chunks.documentId, beside.documentId)))).toEqual([from]);
    });
    await expect(getPageDetails(reader, sub.documentId)).rejects.toMatchObject({ code: 'page_not_found' });
    // Still searchable: nothing had to be read again.
    expect([now.Sub.indexedVersionId, now.Deep.indexedVersionId, now.Deep.publishedVersionId]).toEqual([sub.versionId, deep.versionId, deep.versionId]);
  });

  it('takes deleted pages along too, so one restored later is not back in the old space', async () => {
    const folder = await page('Folder', from);
    const sub = await page('Sub', from, folder.documentId);
    await archivePage(w.actor, sub.documentId);
    await movePage(w.actor, folder.documentId, { target_space_id: to });
    await restorePage(w.actor, sub.documentId);
    expect((await docs()).Sub).toMatchObject({ spaceId: to, parentId: folder.documentId, archivedAt: null });
  });

  it('sends all of it to review when the new space needs that and the mover cannot approve there', async () => {
    await tx((t) => t.update(spaces).set({ reviewRequired: true }).where(and(eq(spaces.tenantId, w.tenantId), eq(spaces.id, to))));
    const folder = await page('Folder', from);
    const sub = await page('Sub', from, folder.documentId);
    const deep = await file('Deep', from, sub.documentId);
    await movePage(await member({ [from]: 'editor', [to]: 'editor' }), folder.documentId, { target_space_id: to });

    const now = await docs();
    for (const t of ['Folder', 'Sub', 'Deep']) expect(now[t], t).toMatchObject({ spaceId: to, indexedVersionId: null, publishedVersionId: null });
    await tx(async (t) => {
      expect(await t.select().from(chunks)).toEqual([]);
      const states = await t.select({ id: versions.id, status: versions.status }).from(versions);
      expect(states.map((s) => s.status)).toEqual(['pending_review', 'pending_review', 'pending_review']);
      expect(states.map((s) => s.id).sort()).toEqual([folder.versionId, sub.versionId, deep.versionId].sort());
    });
  });

  it('gives a page inside a free address when its own is taken there', async () => {
    const folder = await page('Folder', from);
    await page('Sub', from, folder.documentId, 'prices');
    await page('Taken', to, null, 'prices');
    await page('Taken 2', to, null, 'prices-2');
    await movePage(w.actor, folder.documentId, { target_space_id: to });
    const slugs = await tx((t) => t.select({ slug: pages.slug }).from(pages).where(eq(pages.spaceId, to)));
    expect(slugs.map((s) => s.slug).sort()).toEqual(['folder', 'prices', 'prices-2', 'prices-3']);
  });

  it('a proposed change waiting on a page follows it', async () => {
    const folder = await page('Folder', from);
    const sub = await page('Sub', from, folder.documentId);
    await tx((t) =>
      t.insert(suggestions).values(
        [folder, sub].map((p) => ({ tenantId: w.tenantId, documentId: p.documentId, spaceId: from, kind: 'insert' as const, proposedMarkdown: 'x', reason: 'r', blockedBy: 'protection' as const }))
      )
    );
    await movePage(w.actor, folder.documentId, { target_space_id: to });
    expect((await tx((t) => t.select({ s: suggestions.spaceId }).from(suggestions))).map((r) => r.s)).toEqual([to, to]);
  });

  it('stays put inside when only the place in the same space changes', async () => {
    const folder = await page('Folder', from);
    const sub = await page('Sub', from, folder.documentId);
    const other = await page('Other', from);
    const before = (await docs()).Sub;
    await movePage(w.actor, folder.documentId, { target_space_id: from, target_parent_id: other.documentId });
    expect((await docs()).Sub).toEqual(before);
    expect(sub.documentId).toBe(before.id);
  });

  it("refuses to carry away a partner's fixed folder", async () => {
    const folder = await page('Folder', from);
    const fixed = await page('Services', from, folder.documentId);
    await seedPartnerFolder(fixed.documentId);
    await expect(movePage(w.actor, folder.documentId, { target_space_id: to })).rejects.toMatchObject({ code: 'folder_fixed' });
    expect((await docs()).Folder.spaceId).toBe(from);
  });

  it("does not take someone else's page into or out of the Inbox unseen", async () => {
    const inbox = await addSpace(w, 'inbox');
    const me = await member({ [from]: 'editor', [to]: 'editor' });
    const mine = await page('Mine', from);
    const theirs = await page('Theirs', from, mine.documentId);
    await tx((t) => t.update(documents).set({ createdBy: me.principalId }).where(eq(documents.id, mine.documentId)));
    await expect(movePage(me, mine.documentId, { target_space_id: inbox })).rejects.toMatchObject({ code: 'forbidden' });

    await tx((t) => t.update(documents).set({ spaceId: inbox }).where(inArray(documents.id, [mine.documentId, theirs.documentId])));
    await expect(movePage(me, mine.documentId, { target_space_id: to })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await docs()).Theirs.spaceId).toBe(inbox);
  });

  it('says in the audit log how much went along', async () => {
    const folder = await page('Folder', from);
    await page('Sub', from, folder.documentId);
    await movePage(w.actor, folder.documentId, { target_space_id: to });
    const events = await tx((t) => t.select().from(auditEvents).where(eq(auditEvents.type, 'page.moved')));
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ fromSpaceId: from, toSpaceId: to, itemsInside: 1 });
  });

  it('puts all of it back when moved back', async () => {
    const folder = await page('Folder', from);
    await page('Sub', from, folder.documentId);
    await movePage(w.actor, folder.documentId, { target_space_id: to });
    await movePage(w.actor, folder.documentId, { target_space_id: from });
    expect((await docs()).Sub.spaceId).toBe(from);
  });

  /** The least a partner account needs for its folder ids to be looked up. */
  async function seedPartnerFolder(pageId: string) {
    const { partnerId } = await makePartner();
    const folders = { topics: pageId, website: pageId, files: pageId, treatments: pageId, care_guides: pageId, promotions: pageId, policies: pageId };
    await getDb().insert(partnerAccounts).values({
      partnerId, externalId: randomUUID(), workspaceId: w.tenantId, spaceId: from, websiteSpaceId: from, internalSpaceId: from, agentId: randomUUID(), folders, templateKey: 'salon', templateVersion: 1,
    });
  }
});
