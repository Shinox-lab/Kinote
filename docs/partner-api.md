# Partner API

For a partner whose product opens a Kinote account for each of its clients. One call opens a client's own workspace with
its folders and returns a key; the same API renews keys, lets the client's people in, and suspends, resumes and closes the
account.

Base address: `https://app.getkinote.app/api/v1/partner`. JSON, `snake_case` fields. Every call carries the partner
credential Kinote gave you:

```
Authorization: Bearer lwptr_…
```

**Keep the credential on your server.** It cannot read a client's content itself, but it can make a key, and a key can
read and change that client's account. Every call is logged. If it may have leaked, ask Kinote for a new one: both work
until the old one is revoked, so nothing stops.

## Calls

| Call | Answer |
|---|---|
| `POST /accounts` | `201` a new account with its first key. `200` when the `external_id` already has one: that account, unchanged, `key: null` |
| `GET /accounts/{external_id}` | `200` the account and its keys, without secrets |
| `POST /accounts/{external_id}/keys` | `201` a new key; the others keep working |
| `DELETE /accounts/{external_id}/keys/{key_id}` | `200`; the key stops at once |
| `POST /accounts/{external_id}/sign-in-links` | `201` a link that signs one person in to this client's workspace, once, within 60 seconds |
| `GET /accounts/{external_id}/people` | `200` the people who have access now |
| `DELETE /accounts/{external_id}/people/{person_ref}` | `200` the people left; this person is out within seconds |
| `POST /accounts/{external_id}/suspend` | `200`; every key answers `suspended` until resumed, and everyone is signed out |
| `POST /accounts/{external_id}/resume` | `200`; everything is as it was |
| `DELETE /accounts/{external_id}` | `200`; closes the account: keys stop and people are signed out at once, content is erased after 30 days |

Every call can be repeated safely, except that each `POST …/keys` makes another key and each `POST …/sign-in-links`
another link. `external_id` is your own id for the
client, a UUID; it is unique among your accounts and never shared with another partner.

### Opening an account

```json
POST /accounts
{ "external_id": "3b0f8c1e-5a77-4d0e-9a39-2f4a6c0b1d2e", "name": "Test Spa", "template": "salon", "timezone": "Asia/Kuala_Lumpur" }
```

`template` is `salon` or `clinic`. `name` is 1 to 120 characters. `timezone` must be a real one; it is not used yet. An
unknown field is refused.

```json
{ "external_id": "3b0f8c1e-…", "account_id": "…", "state": "ready", "content_kept_until": null,
  "mcp_url": "https://app.getkinote.app/mcp",
  "space": { "id": "…", "name": "Test Spa" },
  "website_space": { "id": "…", "name": "Website" },
  "folders": { "topics": "…", "website": "…", "files": "…",
               "treatments": "…", "care_guides": "…", "promotions": "…", "policies": "…" },
  "template": { "key": "salon", "version": 1, "suggested_topics": [ { "key": "about_us", "title": "About us" } ] },
  "keys": [ { "id": "…", "prefix": "…", "created_at": "…", "expires_at": "…", "revoked_at": null, "last_used_at": null } ],
  "key": { "id": "…", "secret": "lwagt_…", "expires_at": "…" } }
```

Every answer about an account has this shape.

- **`key` is there once**, in the answer that made it. Store `secret` then; it cannot be shown again. If the answer is
  lost, ask for a new key and revoke the one you never received (`keys` lists its `prefix`).
- `state` is `ready`, `suspended` or `closed`. Setup finishes inside the call, so there is nothing to wait for.
- `folders` are empty pages to put content under (`under` in `kinote_create`). `treatments`, `care_guides`, `promotions`
  and `policies` are inside `files`. A page without text is never found by search. The client's people cannot rename, move
  or delete these seven pages; a key can.
- `website_space` holds the `website` folder and what is under it. Your key writes there; the client's people only read
  it. Everything else is in `space`, which they edit. **A search that names no space covers both.** One that names
  `space` alone leaves the website out.
- The client's people also have a space named **Internal**, for what your program should not see. Your key has no role in
  it, and nothing from it appears in any tool, in `kinote_changes` or in these answers.
- `suggested_topics` are titles to offer your client. Kinote makes no pages from them. An account keeps the template
  version it was opened with.

### Keys

A key works on `mcp_url` as a bearer token, for that client only, to read and edit. It lasts 365 days. An account can have
5 working keys at once. To renew: make a new key, switch to it, revoke the old one.

What a key writes is not held for review. It is normally searchable within 10 seconds; that is usual, not promised.

### Letting the client's people in

```json
POST /accounts/{external_id}/sign-in-links
{ "person_ref": "user-81", "name": "Rosa Tan" }

201 { "url": "https://app.getkinote.app/partner-sign-in#lwsil_…", "expires_at": "…" }
```

Ask for the link **when the person clicks**, after your own check that they may open this client, and send their browser
to `url` at once. It works once, for 60 seconds. Don't store, log or email it: whoever opens it is signed in.

- `person_ref` is your own id for the person: 1 to 100 letters, digits, `_`, `.`, `:` or `-`. Not an email address: Kinote
  never matches people by email. The same `person_ref` is the same person each time; a new `name` replaces the old one.
- They are signed in to this client's workspace only, for 12 hours, however much they use it. Then, or after signing out,
  Kinote tells them to open it again from your dashboard. They have no Kinote password, unless you allow them a login of
  their own (below).
- They write, edit and upload in `space` and in Internal, and read `website_space`. They cannot make more spaces. They see no plan, price, member list, key or other
  workspace. They take no seat.
- 20 people of one client can have access at a time.
- Every page they see carries a notice to keep customer records out. Kinote cannot recognise such records, so say it in
  your dashboard too.

**Taking access away:** `DELETE …/people/{person_ref}` ends the person's sessions, closes pages they have open, voids
links they have not used and erases a login of their own. Call it when they leave the client or lose the right in your
product: Kinote does not hear of that by itself. What they wrote stays. A later link lets them back in.

**A login of their own.** Send `"own_login": true` with a sign-in link and the person can also set up an email and a
password in Kinote, to sign in without your dashboard. Send it for the client's owner, not for all its staff.

- They choose **Set up my own login** in their account menu. Kinote emails them a link, which asks for the password they
  chose. You never see the address or the password, and have nothing to send.
- It is the same person: your links go on working and open the same pages, and they see no more than before.
- They stay signed in for 14 days, longer while they use it, up to 90. **Without the `DELETE` above, someone who left the
  client can go on signing in,** since they no longer need your dashboard. After it, a new link lets them back in without a
  login of their own, until you send `true` again.
- `"own_login": false` takes it away: the login is erased and its sessions end, while your link still works. Left out,
  nothing about it changes. To give a login another email address, take it away and allow it again.
- `GET …/people` says for each person `"own_login"`: `no`, `allowed` (not set up yet) or `set`.
- While the account is suspended or closed, signing in is refused.
- An address can have one Kinote login. One that has an account already is refused, by email, so the owner of two
  clients needs two addresses.

`kinote_changes` tells you what they changed (`by: "person"`), about 20 seconds after they stop typing. A page they move
into Internal is `deleted` to you, and one they move out is `created`. If a page you can read links to an Internal one,
the link's text (that page's title) is there for you to read, as any text on the page is.

### Suspending and closing

A key of a suspended account gets HTTP `423` with `{ "error": "suspended" }` on `mcp_url`, before any tool runs, so expect it
in place of a normal MCP answer. A revoked or expired key, or one of a closed account, gets `401`.

Both also end the sessions of the client's people. After a resume, each needs a new link.

Closing keeps the content for 30 days; `content_kept_until` says until when. Within that time Kinote can bring the account
back if you ask; its old keys stay revoked, so ask for a new one. After that the content is erased for good, and the same
`external_id` can be opened afresh.

## Errors

```json
{ "error": "limit_reached", "message": "The limit for this has been reached." }
```

| Status | `error` | When |
|---|---|---|
| 400 | `validation_failed` | A field is missing or wrong (`issues` says which) |
| 400 | `invalid_template` | There is no template with that name |
| 401 | `unauthenticated` | The credential is missing, wrong or revoked |
| 404 | `not_found` | You have no such account, or it has no such key or person |
| 409 | `account_closed` | Opening, a new key, a sign-in link, suspending or resuming on a closed account |
| 409 | `limit_reached` | 5 keys already work, 20 people have access, or you have used your number of accounts |
| 423 | `suspended` | A sign-in link for a suspended account |
| 429 | `rate_limited` | Over 60 calls a minute; wait `Retry-After` seconds |
| 5xx | `internal_error` | Something failed at Kinote. Nothing was left half-made: call again |

## Limits per client

These are Kinote's defaults; Kinote confirms the values in production when it gives you the credential.

| | |
|---|---|
| Search, read and browse | 60 a minute together |
| Create, edit, move and delete | 30 a minute together |
| One file | 50 MB |
| Storage and AI use | As the client's plan |

All keys of one client share these. One client's use never counts against another's.

## Privacy

- What people type into search or Ask is **not stored** in Kinote for your clients. It is sent to the provider that turns
  text into numbers for the search (the embedding provider), and for Ask to the answering model.
- Only a fingerprint of a key or credential is stored.
- Each client is a separate workspace. A key that names another client's page gets the same answer as for a page that does
  not exist.
- Customer records do not belong in Kinote.

Plans and prices are not part of this API. A client who wants more than its plan includes talks to Kinote.
