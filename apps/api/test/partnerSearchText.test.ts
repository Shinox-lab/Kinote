import { describe, test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { asc, eq } from 'drizzle-orm';
import { auditEvents, withTenantTx } from '@kinote/db';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { agentWorld, callTool, mcpRequest } from './support/mcpkit.js';
import { makePartner, partnerClient, PUBLIC_URL } from './support/partnerkit.js';

describe('what people ask a partner client is not stored', () => {
  let app: ReturnType<typeof buildTestApp>;
  let logged = '';
  useTestDb();
  beforeEach(() => {
    logged = '';
    const stream = new Writable({ write: (chunk, _enc, done) => ((logged += String(chunk)), done()) });
    app = buildTestApp({ publicUrl: PUBLIC_URL, logger: { level: 'trace', stream } });
  });

  const calls = async (tenantId: string) =>
    (
      await withTenantTx(tenantId, (tx) =>
        tx.select().from(auditEvents).where(eq(auditEvents.type, 'mcp.tool_call')).orderBy(asc(auditEvents.createdAt), asc(auditEvents.id))
      )
    ).map((r) => r.payload as { tool: string; args: unknown; error: string | null });

  test('the question is in no row and no log, however it is sent', async () => {
    const a = (await partnerClient(app, (await makePartner()).token).open()).json();
    const q = 'zebra-pregnancy-question';
    const sent: Array<[string, unknown]> = [
      ['kinote_search', { query: q, limit: 3, find: 'pages' }],
      ['kinote_ask', { question: q }],
      ['kinote_search', { q }],
      ['kinote_search', { query: 'x', find: q }],
      ['kinote_search', { query: 'x', space: q }],
      ['kinote_search', { query: 'x', limit: q }],
      ['kinote_ask', { question: 'x', space: q }],
      ['kinote_serch', { query: q }],
      [q, {}],
    ];
    for (const [name, args] of sent) await mcpRequest(app, a.key.secret, 'tools/call', { name, arguments: args });
    const rows = await calls(a.account_id);
    assert.equal(rows.length, sent.length);
    assert.ok(!JSON.stringify(rows).includes(q), JSON.stringify(rows.filter((r) => JSON.stringify(r).includes(q))));
    assert.deepEqual([rows[0]!.tool, rows[0]!.args, rows[0]!.error], ['kinote_search', { limit: 3, find: 'pages' }, null]);
    assert.ok(rows[4]!.error, 'a refused call is still marked as refused');
    assert.equal(rows[7]!.tool, 'unknown');
    assert.ok(logged.length > 0);
    assert.ok(!logged.includes(q));
  });

  test('its other tools are logged as they are', async () => {
    const a = (await partnerClient(app, (await makePartner()).token).open()).json();
    await callTool(app, a.key.secret, 'kinote_browse', { under: a.folders.files });
    assert.deepEqual((await calls(a.account_id))[0]!.args, { under: a.folders.files });
  });

  test('an ordinary workspace keeps its log as it is', async () => {
    const w = await agentWorld(app, 'plain');
    await callTool(app, w.token, 'kinote_search', { query: 'hello' });
    assert.deepEqual((await calls(w.tenant.id))[0]!.args, { query: 'hello' });
  });
});
