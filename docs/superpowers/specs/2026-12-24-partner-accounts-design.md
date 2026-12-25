# Partner accounts: open a client's Kinote by API — design

24 Dec 2026 · Part 1 of the booking platform's onboarding request

## Why

Shinox sells a WhatsApp booking bot to salons, spas and clinics. Each client's bot answers from its own Kinote.
Connecting a client takes seven manual steps, repeated in part whenever a key expires, and the mistakes are costly:
review left on (the bot finds nothing), a key that reaches another client's content, a key that expires unnoticed.

Success: the Shinox control panel makes one call and gets back a working key. Nobody opens Kinote. A page written
with that key is searchable, normally within 10 seconds.

## Decided by the owner

- One workspace per client. The feature lives in Kinote, not in the console (Kinote-SaaS).
- It is a partnership: every client is on the **Starter** plan, included, **with no billing**.
- A client that wants more than Starter deals with **Kinote directly**. The partner API cannot see or change plans.
- What people type into search is not stored for partner accounts.

## Scope

**In:** the partner credential; open, read, suspend, resume and close an account; issue and revoke keys; the folders and
the two templates; erasing closed accounts after 30 days; putting partner workspaces on Starter in the console.

**Out, next rounds:** the "Edit this in the booking dashboard" notice; keeping a folder page out of search if someone
types on it; everything in Part 3 of the request (replace a page, structured search, file upload by API, sign-in links,
changes feed); inviting a client's owner by API; a partner page in the web app.

**Must not happen**

- One client's key reaching another client's content, or learning that it exists.
- The live **Clinic** space changing in any way. It is not a partner account and is not moved.
- A repeated or failed call leaving two accounts, or half of one.
- A secret in a log, URL, error or later answer.
- The erase job touching any workspace that is not a closed partner account.

## Approaches considered

1. **In Kinote, one database transaction (chosen).** All or nothing comes free, and keys never leave Kinote except in
   the answer. Cost: a small change in the console so it knows which plan applies.
2. **Through the console.** Plans already live there, but every key would pass through a second system, and opening a
   client would need both to be up.
3. **A script over today's API.** Least code, but several separate calls (so half-made accounts), and it needs a
   person's login, which can read everything.

A space per client in one workspace was also rejected: space names must be unique in a workspace (two "Glow Spa"
clients collide), and limits, suspension and erasing all work per workspace.

## The API

Base `https://app.getkinote.app/api/v1/partner`. The public proxy already forwards `/api/`. JSON, snake_case fields,
`Authorization: Bearer <partner credential>`.

| Call | Answer |
|---|---|
| `POST /accounts` | `201` new, with the first key. `200` if the `external_id` exists: the same account, `key: null` |
| `GET /accounts/{external_id}` | `200` state, space, folders, keys without secrets |
| `POST /accounts/{external_id}/keys` | `201` a new key. Older keys keep working |
| `DELETE /accounts/{external_id}/keys/{key_id}` | `200`; stops at once; repeating it is harmless |
| `POST /accounts/{external_id}/suspend`, `/resume` | `200`; repeating is harmless |
| `DELETE /accounts/{external_id}` | `200`; keys stop at once; `content_kept_until` is 30 days ahead |

```json
POST /accounts
{ "external_id": "<uuid>", "name": "Test Spa", "template": "salon", "timezone": "Asia/Kuala_Lumpur" }

201
{ "external_id": "…", "account_id": "…", "state": "ready", "content_kept_until": null,
  "mcp_url": "https://app.getkinote.app/mcp",
  "space": { "id": "…", "name": "Test Spa" },
  "folders": { "topics": "…", "website": "…", "files": "…",
               "treatments": "…", "care_guides": "…", "promotions": "…", "policies": "…" },
  "template": { "key": "salon", "version": 1,
                "suggested_topics": [ { "key": "about_us", "title": "About us" } ] },
  "keys": [ { "id": "…", "prefix": "…", "created_at": "…", "expires_at": "…", "revoked_at": null, "last_used_at": null } ],
  "key": { "id": "…", "secret": "<shown once>", "expires_at": "…" } }
```

- `state` is `ready`, `suspended` or `closed`. `preparing` is never sent: setup finishes inside the call.
- Every account answer has this shape; `key` is filled only when a key was just made.
- A repeated create changes nothing, even with another name or template.
- `timezone` is checked and otherwise unused: Kinote works in UTC.
- Keys last 365 days. At most 5 live keys per account.

**Errors** use Kinote's usual shape, `{ "error": "<code>", "message": "<sentence>" }`. The code is in `error`.

| Status | `error` | When |
|---|---|---|
| 400 | `validation_failed`, `invalid_template` | A bad field; an unknown template |
| 401 | `unauthenticated` | Missing, wrong or revoked credential |
| 404 | `not_found` | No such account or key **for this partner** (another partner's looks the same) |
| 409 | `account_closed` | Create, new key, suspend or resume on a closed account |
| 409 | `limit_reached` | Too many live keys, or the partner's account allowance is used up |
| 423 | `suspended` | On `/mcp`: the account is suspended |
| 429 | `rate_limited` | Over 60 partner calls a minute; `Retry-After` says when |

## How it works

**Partner and credential.** Three global tables: `partners` (key such as `shinox`, name, service user, account allowance),
`partner_credentials` (SHA-256 only, first 8 characters, created, last used, revoked) and `partner_events` (who did what to
which `external_id`, when, with which credential, and the outcome). The credential is `lwptr_<partner id>.<secret>` and is
accepted only on the partner routes. Several can be live at once, so replacing one needs no downtime. The owner makes,
lists and revokes them with a command on the server; the secret prints once.

**The account row.** `partner_accounts`: partner, `external_id` (unique per partner), workspace, space, agent, folder ids,
template and version, suspended and closed times. Names are never used to find anything.

**Opening an account** is one transaction, behind a lock on partner + `external_id`: workspace with its Inbox, space
(review off), agent (always-review off), editor access to that space only, the seven folders, the key, the account row.
Any failure undoes all of it. Two calls at once: the second waits, then gets the existing account. The per-person limit
on free workspaces does not apply here.

**The owner of the workspace.** An agent stops working if the person who owns it leaves, so each partner has a *service
user* that owns its workspaces. It has no password, and its address ends in `.invalid`, so it can never receive a reset
link or sign in. It takes no seat (as the demo's colleagues take none), is reported to the console as no owner email, and
mail to it is skipped.

**The key** has the read and edit abilities, not capture. It carries its workspace, and the database keeps workspaces
apart, so another client's page ids answer "not found" as they do today.

**Folders** are pages with no text. Kinote never indexes a page without text, so search cannot return them. No sample
content is made.

**Templates** live in code as `salon` and `clinic`, each with a version. An account keeps the version it was made with.
The topics are the table in the request, as data only.

**Suspending** is a mark on the account row, checked at key sign-in on `/mcp` and on file links. It is deliberately *not*
the console's billing suspension: that one still lets the bot search, and the console re-sends its own value on every sync
and would undo ours.

**Closing** revokes every key and hides the workspace, as deleting one does now. A daily worker sweep erases accounts closed
over 30 days ago: stored files first, then every row, including the account row, so the same `external_id` can start
afresh. The database function refuses any workspace that is not a closed partner account past its date. Within the 30 days
staff can bring an account back with a server command; Shinox then asks for a new key.

**Search text.** For partner accounts the tool log keeps the call (tool, time, pages shown) but not the question, for both
search and Ask.

## In the console (Kinote-SaaS)

- Kinote's workspace listing gains `partner` (the partner's key, or null). Additive, so an older console ignores it.
- An account can be marked as a partner's account: its partner key and the included plan. Staff do this once: an account
  called Shinox, key `shinox`, plan Starter.
- On sync, a partner workspace goes under that account, on that plan, marked **Not billed** (this mode exists). Plan caps per
  account do not apply. It never goes to Free by adoption. If no account carries the key, it stays Unassigned with the
  reason "partner not set up", and the next sync tries again.
- Until the first sync (every 5 minutes by default) a new workspace has the Free limits.

**Upgrades.** A client asks Kinote. Staff either change the plan while it stays Not billed, or, to charge by card, move the
workspace to an account in the client's own name on Free, set it to billed, and the client buys in the billing area. Both
work in today's console. A workspace must leave the Shinox account before a client gets access to billing, because
a billing contact sees every workspace on the account. The workspace, its content and its keys do not change.

## Known limits

- **A partner credential can make a key, and a key can read that account.** The credential cannot read content itself, but
  whoever holds it can get in through a new key. It belongs only on the control panel's server; every key made is logged.
- **10 seconds is normal, not promised.** The worker looks for work every second but serves workspaces in turn, so another
  client's large file can delay a page. We measure it before go-live; if it is too slow, we run a second worker.
- **Search text still reaches the embedding provider**, which turns the question into numbers. "Not stored" is about Kinote.
- **A slow provider can outlast the bot's 4 seconds.** Kinote waits up to 30 before falling back to keywords. Next round.
- People invited to a suspended workspace can still open it. Nobody is invited in this round.

**Limits per client** (code defaults; confirm production's before replying): 60 search, read and browse calls a minute
together; 30 creates and deletes a minute together; 50 MB a file; storage and credits as Starter. Both of a client's keys
share these, and clients do not affect each other's counts.

## Proof

| Their test | How |
|---|---|
| 1. Create, write, search | Against the running stack; report the median and slowest of 20 runs |
| 2. Same create twice, and at once | Real Postgres, parallel calls: one account |
| 3. Stopped halfway | Fail at each step: nothing left; the next call gives a complete account, review off |
| 4. Two clients, same name | A's key tries every tool with B's ids: "not found" |
| 5. Partner credential | Refused on `/mcp` and every other route; another partner's account is `not_found` |
| 6. Two keys | Both work; one revoked fails at once, the other carries on |
| 7. Suspend, resume | `suspended`, then everything is there, also after a console sync |
| 8. Empty for search | Folder names as questions return nothing, in both search modes |
| 9. Clinic unchanged | The same set of questions before and after deployment |

Also: the erase job removes a due account's rows and files and refuses an open one, one not yet due and an ordinary
workspace; no secret or question appears in logs or tables; the console puts a partner workspace on Starter, Not billed.

## Going live

1. Merge Kinote, then the console (its copy of Kinote's contract is pinned to a Kinote commit). Deploy both, in either
   order: with no partner made, nothing changes for anyone.
2. Mark the Shinox account in the console.
3. Make the partner and a **test** credential on the server; the owner hands it over privately.
4. Run the nine tests on production with test clients, then close them.
5. Send the booking platform the API description and the measured numbers. Make the real credential.

The date depends on review and deployment, so none is promised here.

## Left to the builder

Table and column details, how the existing workspace and page creation is reused inside one transaction, command names,
and the console's screen layout, following each repository's conventions.
