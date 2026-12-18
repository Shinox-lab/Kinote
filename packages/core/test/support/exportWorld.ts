import { expect } from 'vitest';
import * as Y from 'yjs';
import { createServerEditor } from '@kinote/shared';
import { DRAWINGS_MAP } from '@kinote/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { documents, pageFieldValues, pages, spaces, withTenantTx } from '@kinote/db';
import { bootstrapTenant, createAgent, signUpMember } from '../../../../apps/api/test/support/testkit.js';
import { uploadRequest } from '../../../../apps/api/test/support/multipart.js';

type Headers = Record<string, string>;

/** A 1×1 PNG. */
export const PNG_BYTES = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

/**
 * A small workspace for export tests: spaces Eng and Sales; Eng/Onboarding →
 * Laptop setup (which links to Sales/Pricing), a Customers collection with
 * two rows and fields, a PNG under Onboarding, an archived page Onboarding
 * links to, an archived space; and Inbox items by the owner, a member, the
 * owner's agent, the member's agent and a connector.
 */
export async function exportWorld(app: FastifyInstance) {
  const { tenant, owner, headers, inboxSpace } = await bootstrapTenant(app, { name: 'Acme Co', slug: 'acme-co' });
  const member = await signUpMember(app, tenant.id, 'member');
  const req = (method: 'GET' | 'POST' | 'PATCH', h: Headers, url: string, payload?: unknown) =>
    app.inject({ method, url, headers: h, ...(payload === undefined ? {} : { payload: payload as object }) });

  const space = async (name: string) => {
    const res = await req('POST', headers, '/api/v1/spaces', { name, slug: name.toLowerCase() });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };
  let n = 0;
  const page = async (spaceId: string, title: string, markdown: string, parentId: string | null = null, h: Headers = headers) => {
    const res = await req('POST', h, '/api/v1/pages', { space_id: spaceId, parent_id: parentId, title, slug: `p-${++n}`, markdown });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };

  const eng = await space('Eng');
  const sales = await space('Sales');
  const old = await space('Old');
  const pricing = await page(sales, 'Pricing', 'Our prices.');
  const archived = await page(eng, 'Retired plan', 'Gone.');
  const onboarding = await page(eng, 'Onboarding', `Start here. See [[${archived}]].`);
  const laptop = await page(eng, 'Laptop setup', `Then read [[${pricing}]].`, onboarding);
  const customers = await page(eng, 'Customers', 'Our customers.');
  expect((await req('POST', headers, `/api/v1/pages/${customers}/collection`)).statusCode).toBe(201);
  const field = async (body: unknown) => (await req('POST', headers, `/api/v1/collections/${customers}/fields`, body)).json();
  const stage = await field({ name: 'Stage', type: 'select', options: { choices: [{ id: 'won', name: 'Signed', color: 'green' }, { id: 'lead', name: 'Lead', color: 'gray' }] } });
  const seats = await field({ name: 'Seats', type: 'number' });
  const account = await field({ name: 'Account', type: 'page' });
  const acme = await page(eng, 'Acme Ltd', 'A customer.', customers);
  const globex = await page(eng, 'Globex', 'Another.', customers);
  // Live field values as collab mirrors them (the export reads this mirror; no collab server in these tests).
  await withTenantTx(tenant.id, (tx) =>
    tx.insert(pageFieldValues).values([
      { tenantId: tenant.id, pageId: acme, fieldId: stage.id, value: 'won' },
      { tenantId: tenant.id, pageId: acme, fieldId: seats.id, value: 12 },
      { tenantId: tenant.id, pageId: acme, fieldId: account.id, value: [pricing] },
      { tenantId: tenant.id, pageId: globex, fieldId: stage.id, value: 'lead' },
    ])
  );

  const up = await app.inject(uploadRequest('/api/v1/files', headers, { name: 'shot.png', data: PNG_BYTES, type: 'image/png' }, { space_id: eng, parent_id: onboarding }));
  expect(up.statusCode, up.body).toBe(201);
  const png = up.json().document.id as string;

  expect((await req('POST', headers, `/api/v1/pages/${archived}/archive`)).statusCode).toBeLessThan(300);
  await page(old, 'Ancient', 'Old stuff.');
  // Archived directly: the route wants the space emptied first, which is not what this world is about.
  await withTenantTx(tenant.id, (tx) => tx.update(spaces).set({ archivedAt: new Date() }).where(and(eq(spaces.tenantId, tenant.id), eq(spaces.id, old))));

  // A page whose live document holds a drawing (one rectangle) and a link to Laptop setup.
  const flow = await page(eng, 'Flow', 'Placeholder.');
  const editor = createServerEditor();
  const ydoc = editor.blocksToYDoc([
    { id: 'p1', type: 'paragraph', content: [{ type: 'pageLink', props: { documentId: laptop, title: 'Laptop setup' } }], children: [] },
    { id: 'd1', type: 'drawing', props: { drawingId: 'dr1', title: 'Signup flow' }, children: [] },
  ] as never, 'document-store');
  ydoc.getMap('meta').set('title', 'Flow');
  const scene = new Y.Map<unknown>();
  ydoc.getMap<Y.Map<unknown>>(DRAWINGS_MAP).set('dr1', scene);
  scene.set('r1', { id: 'r1', index: 'a0', version: 1, versionNonce: 1, type: 'rectangle', x: 0, y: 0, width: 80, height: 40 });
  await withTenantTx(tenant.id, (tx) =>
    tx.update(pages).set({ ydocState: Buffer.from(Y.encodeStateAsUpdate(ydoc)) }).where(and(eq(pages.tenantId, tenant.id), eq(pages.documentId, flow)))
  );

  // One comment thread on Onboarding.
  const thread = await req('POST', headers, `/api/v1/pages/${onboarding}/threads`, {
    block_id: null,
    quote: 'Start here',
    body: [{ id: 'c1', type: 'paragraph', content: [{ type: 'text', text: 'Looks good', styles: {} }], children: [] }],
  });
  expect(thread.statusCode, thread.body).toBe(201);

  // Inbox items: the owner's, a member's, then three re-attributed as made by agents and a connector.
  const ownInbox = await page(inboxSpace.id, 'My note', 'Mine.');
  const memberInbox = await page(inboxSpace.id, 'Member note', 'Private.', null, member.headers);
  const ownerAgent = await createAgent(tenant.id, owner.userId);
  const memberAgent = await createAgent(tenant.id, member.userId);
  const byOwnerAgent = await page(inboxSpace.id, 'Owner agent note', 'From my agent.');
  const byMemberAgent = await page(inboxSpace.id, 'Member agent note', 'From their agent.');
  const byConnector = await page(inboxSpace.id, 'Connector note', 'From a connector.');
  const reattribute = (id: string, createdByType: 'agent' | 'connector', createdBy: string) =>
    withTenantTx(tenant.id, (tx) => tx.update(documents).set({ createdByType, createdBy }).where(and(eq(documents.tenantId, tenant.id), eq(documents.id, id))));
  await reattribute(byOwnerAgent, 'agent', ownerAgent);
  await reattribute(byMemberAgent, 'agent', memberAgent);
  await reattribute(byConnector, 'connector', '00000000-0000-4000-8000-0000000000cc');

  return {
    tenant, owner, member, headers, inboxSpace, eng, sales, old,
    pricing, archived, onboarding, laptop, customers, acme, globex, stage, seats, png, flow,
    ownInbox, memberInbox, byOwnerAgent, byMemberAgent, byConnector,
  };
}
