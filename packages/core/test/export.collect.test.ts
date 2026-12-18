import { describe, test, expect } from 'vitest';
import { InMemoryObjectStorage } from '@kinote/shared';
import { buildTestApp, useTestDb } from '../../../apps/api/test/support/testkit.js';
import { collectWorkspace, inboxItemIncluded } from '../src/export/collect.js';
import { exportWorld } from './support/exportWorld.js';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MY_AGENT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('inboxItemIncluded', () => {
  const mine = new Set([MY_AGENT]);
  test("the admin's own", () => expect(inboxItemIncluded({ createdByType: 'user', createdBy: ADMIN }, ADMIN, mine)).toBe(true));
  test('another user', () => expect(inboxItemIncluded({ createdByType: 'user', createdBy: OTHER }, ADMIN, mine)).toBe(false));
  test("the admin's agent", () => expect(inboxItemIncluded({ createdByType: 'agent', createdBy: MY_AGENT }, ADMIN, mine)).toBe(true));
  test("another member's agent", () => expect(inboxItemIncluded({ createdByType: 'agent', createdBy: OTHER }, ADMIN, mine)).toBe(false));
  test('a connector', () => expect(inboxItemIncluded({ createdByType: 'connector', createdBy: OTHER }, ADMIN, mine)).toBe(true));
});

/** What a workspace export holds, and where each document goes in the zip. */
describe('collectWorkspace', () => {
  const app = buildTestApp({ storage: new InMemoryObjectStorage() });
  useTestDb();

  test('collects the tree as folders, files beside their page, collections marked', async () => {
    const w = await exportWorld(app);
    const plan = await collectWorkspace(w.tenant.id, w.owner.userId);
    const pathOf = (id: string) => plan.docs.find((d) => d.id === id)?.path;
    expect(plan.spaces.map((s) => s.folder)).toEqual(['Eng', 'Sales', 'My inbox']);
    expect(pathOf(w.onboarding)).toBe('Eng/Onboarding.md');
    expect(pathOf(w.laptop)).toBe('Eng/Onboarding/Laptop setup.md');
    expect(pathOf(w.pricing)).toBe('Sales/Pricing.md');
    expect(pathOf(w.png)).toBe('Eng/Onboarding/shot.png');
    expect(pathOf(w.acme)).toBe('Eng/Customers/Acme Ltd.md');
    const customers = plan.docs.find((d) => d.id === w.customers)!;
    expect(customers.isCollection).toBe(true);
    expect(plan.collections.get(w.customers)!.map((f) => f.name)).toEqual(['Stage', 'Seats', 'Account']);
    const file = plan.docs.find((d) => d.id === w.png)!;
    expect(file.file).toMatchObject({ mimeType: 'image/png', fileName: 'shot.png' });
    expect(plan.workspace).toMatchObject({ name: 'Acme Co', slug: 'acme-co' });
  });

  test('skips archived pages and archived spaces', async () => {
    const w = await exportWorld(app);
    const plan = await collectWorkspace(w.tenant.id, w.owner.userId);
    const ids = new Set(plan.docs.map((d) => d.id));
    expect(ids.has(w.archived)).toBe(false);
    expect(plan.spaces.some((s) => s.id === w.old)).toBe(false);
    expect(plan.docs.some((d) => d.title === 'Ancient')).toBe(false);
  });

  test("Inbox holds only the admin's items, their agents' and connectors'", async () => {
    const w = await exportWorld(app);
    const plan = await collectWorkspace(w.tenant.id, w.owner.userId);
    const inbox = plan.docs.filter((d) => d.spaceId === w.inboxSpace.id).map((d) => d.id).sort();
    expect(inbox).toEqual([w.ownInbox, w.byOwnerAgent, w.byConnector].sort());
    expect(plan.docs.find((d) => d.id === w.ownInbox)!.path).toBe('My inbox/My note.md');
  });

  test('members are listed', async () => {
    const w = await exportWorld(app);
    const plan = await collectWorkspace(w.tenant.id, w.owner.userId);
    expect(plan.members.map((m) => m.role).sort()).toEqual(['member', 'owner']);
  });
});
