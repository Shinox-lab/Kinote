// Checks the partner API against a running Kinote, as the booking platform would use it.
//
//   PARTNER_CREDENTIAL=… pnpm partner:check run --url https://app.example
//   CHECK_KEY=… pnpm partner:check snapshot --url https://app.example --questions questions.txt --out before.json
//   CHECK_KEY=… pnpm partner:check compare  --url https://app.example --questions questions.txt --with before.json
//
// `run` opens two test accounts, checks them, times how long a new page takes to be searchable, and closes them
// again whatever happens. It takes about a minute. `snapshot` and `compare` show that an existing space answers the
// same questions the same way before and after a release; the snapshot holds that space's text, so keep it private.
// Secrets come from the environment only, never the command line, and are never printed.
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

/** New pages timed, half in each of the two accounts, at the same time. */
const TIMED_PAGES = 20;
/** One key may search 60 times a minute. */
const POLL_MS = 1_100;
const GIVE_UP_MS = 60_000;

type Json = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uuidShort = (id: string) => id.slice(0, 8);

const [command, ...rest] = process.argv.slice(2);
function flag(name: string): string {
  const i = rest.indexOf(`--${name}`);
  const value = i >= 0 ? rest[i + 1] : undefined;
  if (!value) throw new Error(`--${name} is missing`);
  return value;
}
function secretFrom(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name} in the environment`);
  return value;
}

let failures = 0;
function check(what: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}${ok || !detail ? '' : ` — ${detail}`}`);
}

async function http(method: string, url: string, token: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json, text/event-stream',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: Json = {};
  try {
    parsed = JSON.parse(text) as Json;
  } catch {
    // Not JSON: the status says enough.
  }
  return { status: res.status, body: parsed };
}

let rpc = 0;
async function tool(mcpUrl: string, key: string, name: string, args: object) {
  const { status, body } = await http('POST', mcpUrl, key, { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } });
  const parts = (body.result?.content ?? []) as Array<{ text?: string }>;
  return {
    status,
    error: body.error as unknown,
    text: parts.map((p) => p.text ?? '').join('\n'),
    refused: body.result?.isError === true,
    structured: (body.result?.structuredContent ?? {}) as Json,
  };
}

async function run(): Promise<void> {
  const url = flag('url').replace(/\/+$/, '');
  const credential = secretFrom('PARTNER_CREDENTIAL');
  const partner = (method: string, path: string, body?: unknown) => http(method, `${url}/api/v1/partner${path}`, credential, body);
  const request = (template: string) => ({ external_id: randomUUID(), name: 'ZZ Partner check', template, timezone: 'Asia/Kuala_Lumpur' });
  const [salon, clinic] = [request('salon'), request('clinic')];

  try {
    // Test 2: the same create, ten times at once, then once more.
    const answers = await Promise.all(Array.from({ length: 10 }, () => partner('POST', '/accounts', salon)));
    const made = answers.find((r) => r.status === 201)?.body;
    if (!made) throw new Error(`no account was opened: ${answers[0]!.status} ${answers[0]!.body.error ?? ''}`);
    check('2. ten creates at once: one 201, nine 200', answers.filter((r) => r.status === 200).length === 9);
    check('2. all name one account, and one key was made', new Set(answers.map((r) => r.body.account_id)).size === 1 && answers.filter((r) => r.body.key).length === 1);
    const again = await partner('POST', '/accounts', salon);
    check('2. a later create: 200, no secret', again.status === 200 && again.body.key === null);
    const second = await partner('POST', '/accounts', clinic);
    check('4. a second client with the same name opens', second.status === 201, String(second.body.error));
    const a = { ...made, secret: made.key.secret as string } as Json;
    const b = { ...second.body, secret: second.body.key.secret as string } as Json;
    const call = (who: Json, name: string, args: object) => tool(who.mcp_url, who.secret, name, args);

    // Test 8: nothing to find yet, folder names included. (Its own key each, so the searches stay inside the limit.)
    const names = ['Typed topics', 'Website', 'Files', 'Treatments', 'Care guides', 'Promotions', 'Policies'];
    const empty = await Promise.all(
      names.flatMap((query) => ['passages', 'pages'].map((find) => call(b, 'kinote_search', { query, find })))
    );
    check('8. folder names as questions find nothing', empty.every((r) => r.status === 200 && /No (passages|pages) match/.test(r.text)));

    // Test 5: the credential itself reads nothing.
    check('5. the credential is refused on /mcp', (await tool(a.mcp_url, credential, 'kinote_browse', {})).status === 401);
    check('5. the credential is refused elsewhere', (await http('GET', `${url}/api/v1/spaces`, credential)).status === 401);
    const unknown = await partner('GET', `/accounts/${randomUUID()}`);
    check('5. an unknown account is not_found', unknown.status === 404 && unknown.body.error === 'not_found');

    // Test 1, timed.
    const time = async (who: Json, n: number): Promise<number[]> => {
      const times: number[] = [];
      for (let i = 0; i < n; i++) {
        const word = `zz${randomUUID().slice(0, 8)}`;
        const created = await call(who, 'kinote_create', { title: `Check ${word}`, under: who.folders.topics, markdown: `The check word is ${word}.` });
        const start = Date.now();
        if (created.refused || created.status !== 200) throw new Error(`a page could not be written: ${created.text || created.status}`);
        for (;;) {
          await sleep(POLL_MS);
          if ((await call(who, 'kinote_search', { query: word })).text.includes(`The check word is ${word}`)) break;
          if (Date.now() - start > GIVE_UP_MS) break;
        }
        times.push((Date.now() - start) / 1000);
      }
      return times;
    };
    const times = (await Promise.all([time(a, TIMED_PAGES / 2), time(b, TIMED_PAGES / 2)])).flat().sort((x, y) => x - y);
    const slowest = times.at(-1)!;
    console.log(`       searchable after: median ${times[times.length / 2]!.toFixed(1)} s, slowest ${slowest.toFixed(1)} s, of ${times.length} pages (looked every ${POLL_MS / 1000} s)`);
    check('1. every new page is searchable within 10 seconds', slowest <= 10);

    // Test 4: one client's key and the other's ids.
    const page = (await call(b, 'kinote_create', { title: 'Private', under: b.folders.topics, markdown: 'Only for client B.' })).structured.page_id as string;
    for (const id of [page, uuidShort(page)]) {
      for (const [name, args] of [['kinote_read', { page_id: id }], ['kinote_browse', { under: id }], ['kinote_download', { page_id: id }], ['kinote_delete', { page_id: id, reason: 'check' }]] as const) {
        const r = await call(a, name, args);
        check(`4. ${name} with the other client's id (${id.length} characters) finds nothing`, r.refused && !r.text.includes('client B'));
      }
    }

    // Test 6: two keys.
    const extra = await partner('POST', `/accounts/${salon.external_id}/keys`);
    const newer = { ...a, secret: extra.body.key?.secret as string };
    check('6. a second key works beside the first', (await call(a, 'kinote_browse', {})).status === 200 && (await call(newer, 'kinote_browse', {})).status === 200);
    await partner('DELETE', `/accounts/${salon.external_id}/keys/${a.key.id}`);
    check('6. the revoked key fails at once, the other carries on', (await call(a, 'kinote_browse', {})).status === 401 && (await call(newer, 'kinote_browse', {})).status === 200);

    // Test 7: suspend and resume.
    const before = await call(newer, 'kinote_browse', { depth: 4 });
    await partner('POST', `/accounts/${salon.external_id}/suspend`);
    const stopped = await http('POST', a.mcp_url, newer.secret, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    check('7. suspended: 423 suspended', stopped.status === 423 && stopped.body.error === 'suspended');
    await partner('POST', `/accounts/${salon.external_id}/resume`);
    check('7. resumed: everything is there', (await call(newer, 'kinote_browse', { depth: 4 })).text === before.text);

    // Test 10: a person of the client's, let in by a link and taken out again.
    const person = `/accounts/${salon.external_id}/people/check-1`;
    const link = await partner('POST', `/accounts/${salon.external_id}/sign-in-links`, { person_ref: 'check-1', name: 'Partner check' });
    const secret = String(link.body.url ?? '').split('#')[1] ?? '';
    const enter = () => http('POST', `${url}/api/v1/auth/partner-sign-in`, credential, { token: secret });
    const [entered, twice] = [await enter(), await enter()];
    check('10. a sign-in link works once', link.status === 201 && entered.status === 200 && twice.status === 404, `${link.status} ${entered.status} ${twice.status}`);
    const asPerson = async (path: string) => {
      const res = await fetch(`${url}/api/v1${path}`, { headers: { authorization: `Bearer ${entered.body.session?.token}`, 'x-tenant-id': String(entered.body.joined?.tenant?.id) } });
      return { status: res.status, body: (await res.json().catch(() => null)) as any };
    };
    const spaces = await asPerson('/spaces');
    const list: Json[] = Array.isArray(spaces.body) ? spaces.body : [];
    const roles = Object.fromEntries(list.map((s) => [s.id, s.myRole]));
    const internal = list.find((s) => s.internal);
    check('10. the person edits the client space and Internal, and only reads the website', roles[a.space.id] === 'editor' && internal?.myRole === 'editor' && roles[a.website_space.id] === 'viewer' && list.length === 3, JSON.stringify(roles));
    const peek = await call(newer, 'kinote_search', { query: 'anything', space: internal?.id });
    check('10. the key cannot see Internal', peek.refused && !(await call(newer, 'kinote_browse', {})).text.includes(String(internal?.name)), peek.text);
    const ownLogin = async (own_login?: boolean) => {
      await partner('POST', `/accounts/${salon.external_id}/sign-in-links`, { person_ref: 'check-1', name: 'Partner check', ...(own_login === undefined ? {} : { own_login }) });
      return (await partner('GET', `/accounts/${salon.external_id}/people`)).body.people?.[0]?.own_login;
    };
    const allowed = [await ownLogin(), await ownLogin(true), await ownLogin(), await ownLogin(false)];
    check('10. a login of their own: only while the partner allows it', allowed.join() === 'no,allowed,allowed,no', allowed.join());
    check('10. the plan is refused to them', (await asPerson('/usage')).status === 403);
    await partner('DELETE', person);
    check('10. taken out, their session is over', (await asPerson('/spaces')).status === 401);
  } finally {
    for (const { external_id } of [salon, clinic]) {
      const closed = await partner('DELETE', `/accounts/${external_id}`);
      // 404: it was never opened. 401: the credential was refused, as said above.
      if (closed.status !== 404 && closed.status !== 401) check(`test account ${external_id} closed (its content is erased in 30 days)`, closed.status === 200);
    }
  }
}

interface Answer {
  question: string;
  find: string;
  text: string;
}

/** Every question in both search modes, inside the key's 60 searches a minute. */
async function ask(): Promise<Answer[]> {
  const url = `${flag('url').replace(/\/+$/, '')}/mcp`;
  const key = secretFrom('CHECK_KEY');
  const questions = readFileSync(flag('questions'), 'utf8').split('\n').map((q) => q.trim()).filter(Boolean);
  if (questions.length === 0) throw new Error('the questions file is empty');
  const pause = questions.length * 2 > 50 ? POLL_MS : 0;
  const answers: Answer[] = [];
  for (const question of questions) {
    for (const find of ['passages', 'pages']) {
      const r = await tool(url, key, 'kinote_search', { query: question, find, limit: 10 });
      if (r.status !== 200 || r.refused) throw new Error(`"${question}" was refused: ${r.status} ${r.text}`);
      answers.push({ question, find, text: r.text });
      if (pause) await sleep(pause);
    }
  }
  return answers;
}

async function main(): Promise<void> {
  if (command === 'run') {
    await run();
  } else if (command === 'snapshot') {
    const answers = await ask();
    writeFileSync(flag('out'), JSON.stringify(answers, null, 2), { mode: 0o600 });
    console.log(`${answers.length} answers saved. The file holds the space's text: keep it private and delete it afterwards.`);
  } else if (command === 'compare') {
    const saved = JSON.parse(readFileSync(flag('with'), 'utf8')) as Answer[];
    const now = await ask();
    check('9. the same questions were asked', saved.length === now.length && saved.every((s, i) => s.question === now[i]!.question && s.find === now[i]!.find));
    for (const [i, s] of saved.entries()) check(`9. ${s.find}: ${s.question}`, s.text === now[i]?.text, 'the answer changed');
  } else {
    throw new Error('usage: partner:check run --url <base> | snapshot --url --questions --out | compare --url --questions --with');
  }
  if (failures > 0) throw new Error(`${failures} check${failures === 1 ? '' : 's'} failed`);
}

main().catch((err: unknown) => {
  console.error('partner-check:', err instanceof Error ? err.message : err);
  process.exit(1);
});
