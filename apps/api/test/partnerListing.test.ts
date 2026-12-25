import { describe, test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { InternalTenantDetailSchema, TenantPageSchema, type PartnerAccount } from '@kinote/contracts';
import { withTenantTx } from '@kinote/db';
import { countSeats } from '@kinote/core';
import { bootstrapTenant, buildTestApp, useTestDb } from './support/testkit.js';
import { bearer } from './support/sourcekit.js';
import { makePartner, partnerClient, PUBLIC_URL } from './support/partnerkit.js';

const TOKEN = 'a'.repeat(40);

describe('what the control plane sees of a partner account', () => {
  let app: ReturnType<typeof buildTestApp>;
  let a: PartnerAccount;
  useTestDb();
  beforeEach(async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL, controlPlaneTokens: [TOKEN] });
    a = (await partnerClient(app, (await makePartner('shinox')).token).open()).json();
  });
  const get = async (path: string) => (await app.inject({ url: `/internal/v1${path}`, headers: bearer(TOKEN) })).json();
  const seen = (t: { partner?: string | null; ownerEmail: string | null; seats: number }) => [t.partner, t.ownerEmail, t.seats];

  test('the listing and the detail name the partner, with no owner email and no seat', async () => {
    const w = await bootstrapTenant(app, { name: 'Plain', slug: 'plain', email: 'plain@example.test' });
    const { tenants } = TenantPageSchema.parse(await get('/tenants'));
    const byId = new Map(tenants.map((t) => [t.id, t]));
    assert.deepEqual(seen(byId.get(a.account_id)!), ['shinox', null, 0]);
    assert.deepEqual(seen(byId.get(w.tenant.id)!), [null, 'plain@example.test', 1]);
    const detail = InternalTenantDetailSchema.parse(await get(`/tenants/${a.account_id}`));
    assert.deepEqual([...seen(detail), detail.usage.seats], ['shinox', null, 0, 0]);
    assert.equal(InternalTenantDetailSchema.parse(await get(`/tenants/${w.tenant.id}`)).partner, null);
  });

  test('the service user takes no seat of the plan', async () => {
    assert.equal(await withTenantTx(a.account_id, (tx) => countSeats(tx, a.account_id, new Date())), 0);
  });
});
