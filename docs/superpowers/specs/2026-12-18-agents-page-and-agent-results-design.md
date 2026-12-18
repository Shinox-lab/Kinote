# Agents page, agent results and whoami — design

18 Dec 2026 · Round 1 of the booking app's Kinote requests

## Why

The booking app (Shinox) keeps each clinic's typed topics and website pages in a Kinote space; its WhatsApp bot
answers from Kinote search. Connecting the first clinic (ABC Clinic) took several manual steps and one stall:

1. **Review was on and nobody could tell.** The new agent had "Always review" on (the default), so all 17 pages
   waited for approval and search found nothing. Nothing on the Agents page or in Kinote's replies pointed at the
   reason. Finding it took longer than the setup.
2. **Access is split across places.** A space grant (viewer/editor) and the key's own abilities (read, capture,
   edit) are set in different places, so it was hard to see what the agent could actually do.
3. **Four values copied by hand.** Address, key, space and expiry date.
4. **Little to debug with.** When the app was refused, the page showed neither the last use nor that calls were
   failing.

And on the MCP side, the app reads page ids and states out of sentences such as
`Created "X" (7fefbb96) under "Typed topics" — indexing.`, which breaks on a wording change.

Success: the next clinic connects with one paste, and if anything holds or refuses its changes, the Agents page
says so, and why, at a glance.

## Scope

This round:

- **A. The Agents page** reworked around what an agent can do, what holds its changes, and what went wrong.
- **B. Stop and undo** that reverses everything an agent did, not only its captures, with counts shown first.
- **C. Refusals recorded**, so the page can say "refused 3 times today: key expired".
- **D. Structured results** on the page tools (request 2) and fixed review wording (request 3).
- **E. `kinote_whoami`** (request 6).
- **F. A connection text**: one value the booking app pastes.

Later rounds, each its own design: replace a page's text in place (request 1), a changes feed (request 4), and a
review choice on the sign-in screen (request 5; browser sign-in already creates a one-space agent and returns a
key).

### Goals

- Whether an agent's changes wait for review, and which setting causes it, is visible on the page and from the API.
- Waiting changes and refusals show in the agent's row in the list.
- One value carries everything a client needs to connect.
- Stop and undo removes what it says it removes, and says it with counts before it runs.
- The booking app can rely on fields, not sentences, for page id, version, state and review id.

### Non-goals

- Merging space review and agent review into one setting. Both stay (see Constraints).
- Changing what token abilities mean, or making a key's abilities editable after it is made.
- Webhooks, a changes feed, page text replace, sign-in screen changes (later rounds).
- A per-agent activity log page.

### Anti-goals

- Changing the text replies existing agents read. Text stays as it is, except that review holds gain a review id.
- Stop and undo overwriting a person's work. Anything a person changed after the agent stays, and is counted as
  kept.
- Agents people sign in from Claude and similar clients becoming less guarded by accident: sign-in keeps
  creating agents with "Always review" on.
- Logging that a looping bot can flood.

## Constraints

- A change waits for review when **the space requires review or the agent has "Always review" on**
  (`packages/core/src/snapshot.ts:218`, `capturesAlwaysReviewed` in `packages/core/src/routing/access.ts`,
  `kinote_delete`). This stays: the agent switch guards spaces against agents signed in from AI clients.
- `agents.always_review` defaults to true in the database, and the OAuth exchange (`apps/api/src/oauth/routes.ts`,
  `exchangeCode`) relies on that default. Do not change the column default.
- Key failures at sign-in (expired, revoked, agent disabled, owner gone) are one indistinguishable 401 to the client
  (`agentActorWhere`, `apps/api/src/auth/actor.ts`). That stays; only Kinote's own record learns the reason.
- A key's abilities can't change after it is made; to give more, make a new key.
- Kinote's main branch is protected: work lands through a pull request.

## Approaches

Three how-decisions, all decided as recommended:

1. **How Stop and undo finds an agent's direct changes.**
   *Chosen:* derive them from what Kinote already records: `documents.created_by` for pages it created, versions
   it wrote (`versions.created_by`), and `page.archived` audit rows it is the actor of. Works for agents already
   connected (the clinic's 17 pages).
   *Rejected:* a new journal of agent actions from now on. Simpler queries, but nothing done before the change
   could be undone.
2. **How refusals are recorded.**
   *Chosen:* two sources. Refusals inside a tool call are already audited (`mcp.tool_call` rows carry the refusal
   text in `payload.error`). Keys turned away at sign-in get a last-refused time, a reason and a day's count on the
   key row: a bot retrying every second updates one row.
   *Rejected:* an audit row per refused sign-in. Full history, but floods the log.
3. **Where whoami lives.**
   *Chosen:* a new read tool, `kinote_whoami`.
   *Rejected:* adding it to `kinote_browse`; the app would dig it out of the map.

Structured results have one sensible way: add `structuredContent` to each page tool's result and declare its shape
as the tool's `outputSchema`; the text stays.

## Design

### A. The Agents page (`apps/web/src/routes/admin/agents.tsx`)

The list and docked pane stay. What changes is what each shows.

**List row**, three lines:

```
● ABC Clinic bot · Desmond
  Clinic (editor)
  17 changes waiting for review · View    Last used 2 min ago · Refused 3× today: key expired
```

- Line 2: the spaces it has a grant on, with the role.
- Line 3, left: waiting changes for this agent, in the review colour, linking to the Reviews page filtered to the
  agent. Hidden at zero. This is the most prominent thing in the row after the name.
- Line 3, right: last used; then refusals in the last 24 hours with the most recent reason, in the warning colour.
  Then, only if none of the above, an expiry warning when the agent's newest active key expires within 14 days
  ("Key expires in 5 days").
- "Waiting" counts what a person can decide on the Reviews page, and nothing else, so the count and the
  filtered page always agree:
  - `pending_review` versions it wrote (`versions.created_by_type = 'agent'`, `created_by` = the agent);
  - `pending_review` versions its captures produced (written by the router, found through
    `capture_changes.version_id` for captures it sent);
  - its open suggestions (`suggestions.proposed_by` = the agent, `status = 'open'`): delete requests and edits
    turned into suggestions.
  Captures waiting for an answer to a routing question are not review and are not counted; they stay on the
  owner's Capture page.

**Panel**, top to bottom:

1. **Header**: name, Active/Disabled, owner, last used. The name and "AI actions a day" form stays here, as today.
2. **Summary line**, one sentence per space it has a grant on, giving the result and its cause:
   - "Can read and edit Clinic · changes go live without review."
   - "Can read and edit Clinic · changes wait for review (set on this agent)."
   - "Can read Handbook · changes wait for review (set on the space)." (both: "set on the space and this agent")
   - Plus the key line: "Key ‘Booking app’ expires 18 Mar 2027." or "No active key."
   - When changes are waiting: "17 changes waiting for review · View".
3. **Spaces**: one row per grantable space with the role select (as today), and under each granted row what the
   agent can actually do there: the role intersected with the abilities of its active keys (with several active
   keys, any key's ability counts) ("Editor · its key can read and edit; capture isn't allowed on its key"). This
   is where the split between grant and key becomes visible instead of being two lists to compare.
4. **Review**: the agent switch, reworded:
   - Label: "Always review this agent's changes"
   - Hint: "Captures, new pages, edits and deletions from this agent wait for a person's approval, even in spaces
     that don't require review. A space that requires review holds them either way."
   - Under it, the per-space result as in the summary, with each space's own setting named and linked to that
     space's settings ("Clinic doesn't require review · change"). The "Approve in your AI client" switch stays in
   this section, unchanged.
5. **Connect**: make a key (name, days, abilities; as today) and the list of keys. Each key row adds "last refused
   2 min ago: key expired" when there is one. Issuing opens the token dialog (F).
6. **Refused calls**: when there were any in the last 24 hours, up to five most recent: time, tool or "sign-in",
   reason. Hidden otherwise.
7. **Danger zone**, at the bottom: Disable / Enable, and Stop and undo (B). The workspace's "Agents may answer
   routing questions" setting stays above the list, as today.

**Default for new agents.** `POST /api/v1/agents` sets `always_review: false` explicitly, so a new agent made on
this page follows its spaces' own setting. Sign-in keeps the column default (true) until round 4. Existing agents
keep their setting. The add-agent form says: "Its changes follow each space's review setting. Turn on Always
review for an agent you don't fully trust."

**Reviews page filter.** `/w/$tenantSlug/reviews?agent=<agentId>` shows only that agent's waiting items, with a
"Showing changes from ABC Clinic bot · Show all" bar. The API list (`GET /api/v1/reviews`) takes `agent` the same
way.

**Reviews page shows suggestions on their own.** Today the queue (`listReviewQueue`,
`apps/api/src/routes/reviews.ts`) lists only held versions and shows a suggestion only when its page also has a
held version. A delete request from `kinote_delete`, or a suggested edit on a page with nothing held, appears
only on the page itself. The queue now also lists open suggestions on pages with no held version, as their own
items (a delete request reads "Delete ‘Opening hours’? Asked by ABC Clinic bot: <reason>" with Delete / Keep),
filtered by agent the same way. This applies with or without the filter, so the badge count and the queue agree
for everyone.

**API additions** to the agent list (`AgentSchema` in `packages/contracts`):

- `waiting: { versions: number; suggestions: number; captures: number; total: number }`
- `refusals: { last24h: number; recent: Array<{ at: string; source: 'sign_in' | 'tool'; tool: string | null; reason: string }> }`
  (up to five)
- `review: Array<{ spaceId: string; spaceName: string; spaceRequiresReview: boolean; changesWait: boolean }>` for
  each granted space
- on `AgentTokenSchema`: `lastRefusedAt`, `lastRefusedReason` (`'expired' | 'revoked' | 'agent_disabled' | 'owner_left'`)

### B. Stop and undo

Today it disables the agent and undoes its captures since a chosen time (`apps/api/src/routes/agents.ts:289`). It
now reverses everything the agent did since that time:

| What the agent did since T | What Stop and undo does | Kept when |
|---|---|---|
| Captures | Undo, as today | as today (someone edited since) |
| Pages it created (`documents.created_by_type = 'agent'`, `created_by = agent`, created ≥ T, live) | Archive them, children before parents | a person changed the page after the agent; or it has a live sub-page the agent didn't create (then it is kept and counted) |
| Versions it wrote on pages it didn't create (≥ T) | Restore the page to the newest version from before its first version since T (`restorePageVersion`) | someone else wrote a version after the agent's last one, or the page has live edits by someone else |
| Its versions still waiting for review | Withdraw them | — |
| Pages it deleted (`page.archived` audit, actor = agent, ≥ T) | Restore them, in the state they had (below) | already restored |
| Pages it moved (`page.moved` audit, actor = agent, ≥ T) | Move them back to the old parent, or the top of the old space if that parent is gone | someone moved it again since |
| Pages it restored (`page.restored` audit, actor = agent, ≥ T) | Archive them again | a person changed the page since |
| Its open suggestions (delete requests, suggested edits) | Withdraw them (new suggestion status `withdrawn`) | — |
| File versions it wrote (`kinote_replace`) | Not undone: listed in the preview by name with a link, "2 files it replaced stay as they are: open them to go back a version" | — |

"A person changed it" means any version or live block change after the agent's own change by anyone other than
the agent. The undo runs as the admin who pressed it.

**Back exactly as it was, without review.** Undo puts a page back in the state it had before the agent touched
it, and that state skips review: the text already passed review then, and a person is the one undoing. So:

- A page the agent deleted comes back with its last version before the delete in the status that version had:
  `indexed` → searchable again (re-indexed, no review); `pending_review` → waiting again. This is a new restore
  path used only by Stop and undo. A person's restore from the page, and `kinote_restore`, keep today's rule
  (the page comes back withdrawn).
- A page the agent edited goes back to the newest version from before its first edit since T, as a new version
  carrying that version's status the same way (`indexed` → indexing, then searchable, with no review;
  `pending_review` → waiting). The agent's "Always review" and the space's review setting don't apply to these.
- The audit rows name the admin and say they came from Stop and undo.

**Preview first.** New `GET /api/v1/agents/:id/stop-preview?since=<iso>` returns the counts without changing
anything. Choosing a time in the Stop and undo box fetches it, and the box reads:

> Stop ABC Clinic bot and undo what it did in the last 7 days. This deletes 17 pages it created, puts back 2 pages
> it edited, brings back 1 page it deleted and withdraws 3 waiting changes. 1 page a person changed since stays.
> The pages it created are what your booking bot looks up: it will find nothing until they're filed again.

The last sentence appears whenever pages it created would be deleted (wording: "Anything that uses these pages
will no longer find them."). The button names the count: "Stop and delete 17 pages". The `POST .../stop` response
grows to the same per-kind counts, and the result line uses them.

### C. Refusals recorded

- **At sign-in:** new `agent_tokens` columns `last_refused_at`, `last_refused_reason` (text, one of the four
  reasons), `refused_day` (date, UTC) and `refused_count` (integer). When `agentActorWhere` finds the key's hash but
  turns it away, it updates those (resetting the count when the day changed) in its own short transaction, after
  deciding the 401. The client still gets the same 401. A failed write is logged, never fails the response.
  A browser sign-in key's one-hour access token expiring is routine (the client refreshes in place), so for those
  keys `expired` is recorded only once the refresh token has expired too.
- **Inside tool calls:** already audited. The agent list reads `mcp.tool_call` rows for the agent in the last 24
  hours with a non-null `payload.error`. The reason shown is the refusal text, first line, cut to 120 characters.
- **Last used** stays as today (`last_used_at`, per key; newest across keys for the agent).
- "Today" in the UI means the last 24 hours.

### D. Structured results and review wording (MCP)

Each page tool returns `structuredContent` alongside its unchanged text, and declares the shape as its
`outputSchema` in `tools/list` (new optional `output` field on `ToolDef`, `apps/api/src/mcp/tool.ts`). Refusals
stay `isError` text with no structured part.

**State**, one field on every result about a page, from the version status:

| Version status | `state` |
|---|---|
| `pending_review` | `waiting_for_review` |
| `extracting`, `indexing` | `indexing` |
| `indexed` | `searchable` |
| `rejected`, `withdrawn`, `failed`, `stored` | the same word |
| a page with no version yet | `draft` |

**Review id:** the id of what a person decides: the version id for a held version (the Reviews page already opens
`?review=<version id>`), the suggestion id for a delete request or a suggested edit. Every structured result that
can be held carries `review_id` (null when not held) and `review_url` (null when not held).

**Shapes:**

- `kinote_create`: `{ page_id, title, space_id, parent_id, version, state, review_id, review_url }`
- `kinote_edit`: `{ page_id, version, state, review_id, review_url, edits: [{ label, result: 'applied' | 'suggested' | 'refused', detail, suggestion_id }] }`
- `kinote_delete`: `{ page_id, result: 'deleted' | 'requested', review_id, review_url }`
- `kinote_move`, `kinote_restore`: `{ page_id, space_id, parent_id, state, review_id, review_url }`
- `kinote_read` (every level): `{ page_id, kind, title, space_id, version, state, indexed_version }`, where
  `version` is the latest version number and `indexed_version` the searchable one (null if none). Paginated reads
  carry the same object on every part.

**Review wording** (request 3), guaranteed and documented: whenever review holds a change, the text contains
`waiting for review (review <first 8 characters of review_id>)`. For example:

```
Created "Opening hours" (7fefbb96) under "Typed topics" — waiting for review (review 1a2b3c4d).
```

`kinote_delete`'s existing "Asked to delete … (request <id>)" sentence gains the same marker, and so does
`kinote_replace`'s "waiting for review in <space>" (the review id is the file version's id). `kinote_capture` and
`kinote_upload` answer before routing decides anything, so nothing is held yet when they reply; they are
unchanged. Other text is unchanged.

`kinote_restore` keeps today's behaviour: its result has `state: 'withdrawn'` and null `review_id`, and its text
stays as it is.

### E. `kinote_whoami`

Read scope, `search` limit, read-only. No arguments. Text is a short summary; structured:

```
{
  agent: { id, name, always_review },
  workspace: { name, slug },
  owner: { name },
  key: { name, prefix, abilities: ['read','edit'], created_at, expires_at, refresh_expires_at },
  spaces: [{ id, name, role: 'viewer' | 'editor', can: ['read','edit'], requires_review, changes_wait_for_review, review_cause: 'space' | 'agent' | 'both' | null }],
  waiting_for_review: number,
  address: '<public url>/mcp'
}
```

`refresh_expires_at` is set for keys from browser sign-in (the access token itself is short-lived); null otherwise.

### F. The connection text

The token dialog (`apps/web/src/components/AgentTokenModal.tsx`) leads with one value, "Connection text", with a
Copy button and the note "Paste this into the app you're connecting. It contains the key: treat it like a
password." Below it, as today, the Claude Code command and the plain address and key for other clients.

Format: `kinote-connect:v1:` followed by base64url (no padding) of UTF-8 JSON:

```
{ "v": 1, "address": "https://kinote.example/mcp", "key": "…", "workspace": "shinox",
  "spaces": [{ "id": "…", "name": "Clinic", "role": "editor" }], "expires_at": "2027-03-18T00:00:00Z" }
```

`spaces` lists every space the agent has a grant on when the key is made; `expires_at` is null for a key that never
expires. The format is documented next to the MCP tools so other apps can read it. It is built in the browser from
the issue response; the server does not store it.

## Testing

- Unit: state mapping; connection text round-trip; review-cause per space; refusal reason mapping.
- API (Postgres tests): waiting counts per agent; refusal columns updated on each failure kind and the day reset;
  stop-preview counts equal what stop then does; each "kept when" rule; restore in a review-required space waits.
- MCP: every page tool's structured result validates against its declared `outputSchema`; the review marker
  appears in the text exactly when `review_id` is set; `kinote_whoami` for a plain key and a sign-in key.
- Web: the row shows waiting and refusals; the summary line for each of the four space/agent combinations; the
  Stop and undo box shows the preview counts and the warning; the dialog's connection text decodes to the issued
  key.
- E2E: one walk-through of the ABC Clinic case: agent with Always review on creates pages → row shows the waiting
  count → link opens the filtered Reviews page.

## Left to the builder

- Layout details within each panel section, following the existing components in `apps/web/src/components/ui.tsx`.
- Query shapes and any index the waiting and refusal counts need (the agent list must stay one request).
- How "live edits by someone else" is checked for a page the agent edited, reusing what capture undo already uses
  where it can.
- Whether the MCP SDK version in use needs an upgrade for `outputSchema`; if so, note it in the plan.
- The order Stop and undo runs the kinds in, as long as children are archived before parents and the preview
  matches.
