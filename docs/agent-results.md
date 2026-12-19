# Agent results

What Kinote's MCP tools give back besides their text, so an app connected to Kinote can act on fields instead of
reading sentences. Everything here is guaranteed: a change to it is a breaking change.

## Structured results

The page tools return `structuredContent` next to their text, and list its shape as the tool's `outputSchema` in
`tools/list`. A refused call is `isError: true` text with no structured part. A client built on the MCP SDK checks
each result against the listed schema.

### `state`

Every result about a page says where it stands, from its latest version:

| Version status | `state` |
|---|---|
| `pending_review` | `waiting_for_review` |
| `extracting`, `indexing` | `indexing` |
| `indexed` | `searchable` |
| `rejected`, `withdrawn`, `failed`, `stored` | the same word |
| a page with no version yet | `draft` |

### Review id

When review holds a change, `review_id` is the id of what a person decides: the held version's id, or the
suggestion's id for a delete request or a suggested edit. `review_url` opens it on the Reviews page (null when the
server has no public address). Both are null when nothing is held.

### Shapes

| Tool | `structuredContent` |
|---|---|
| `kinote_create` | `{ page_id, title, space_id, parent_id, version, state, review_id, review_url }` |
| `kinote_edit` | `{ page_id, version, state, review_id, review_url, edits: [{ label, result: 'applied' \| 'suggested' \| 'refused', detail, suggestion_id }] }` |
| `kinote_delete` | `{ page_id, result: 'deleted' \| 'requested', review_id, review_url }` |
| `kinote_move`, `kinote_restore` | `{ page_id, space_id, parent_id, state, review_id, review_url }` |
| `kinote_read` (every level, every part of a paged read) | `{ page_id, kind, title, space_id, version, state, indexed_version }` |
| `kinote_replace` | `{ page_id, version, status, state, review_id, review_url }`, or for an upload link `{ page_id, upload_id, url, expires_at }` |
| `kinote_whoami` | see below |

`version` is the latest version number (null for a page with none); `indexed_version` is the searchable one (null if
none). `kinote_restore` brings a page back withdrawn: `state` is `withdrawn` until a person puts it back in.

`kinote_capture` and `kinote_upload` answer before Kinote decides where things go, so nothing is held when they
reply. Follow a capture with `kinote_capture_action`.

## The review marker

Whenever review holds a change, the text contains:

```
waiting for review (review <first 8 characters of review_id>)
```

For example:

```
Created "Opening hours" (7fefbb96) under "Typed topics" — waiting for review (review 1a2b3c4d).
```

It appears exactly when `review_id` is set: on `kinote_create`, `kinote_edit`, `kinote_move`, `kinote_delete` (a
delete request) and `kinote_replace`.

## `kinote_whoami`

Read scope, read-only, no arguments. What to check before writing:

```
{
  agent: { id, name, always_review },
  workspace: { name, slug },
  owner: { name },
  key: { name, prefix, abilities: ['read','edit'], created_at, expires_at, refresh_expires_at },
  spaces: [{ id, name, role: 'viewer' | 'editor', can: ['read','edit'],
             requires_review, changes_wait_for_review, review_cause: 'space' | 'agent' | 'both' | null }],
  waiting_for_review: number,
  address: '<public url>/mcp'
}
```

- `can` is what the key does directly in that space: an editor role allows read, capture and edit; a viewer role
  only reads (its edits there become suggestions). Both are limited to the key's abilities.
- `review_cause`: `space` when the space requires review, `agent` when the agent's "Always review" is on, `both`, or
  null when its changes apply at once.
- `refresh_expires_at` is set for keys from browser sign-in (the access key itself is short-lived); null otherwise.
- `address` is null when the server has no public address.

## The connection text

The Agents page shows one value to paste when a key is made, instead of the address, key and workspace copied one
by one:

```
kinote-connect:v1:<base64url of UTF-8 JSON, no padding>
```

The JSON:

```
{ "v": 1, "address": "https://kinote.example/mcp", "key": "…", "workspace": "shinox",
  "spaces": [{ "id": "…", "name": "Clinic", "role": "editor" }], "expires_at": "2027-03-18T00:00:00Z" }
```

- `spaces` lists every space the agent had a grant on when the key was made. Call `kinote_whoami` for the current
  list.
- `expires_at` is null for a key that never expires.
- It contains the key: store it like a password. Kinote does not store it; it is built in the browser when the key
  is shown.

To read it: strip the prefix, decode base64url (add `=` padding first if your decoder needs it), parse the JSON, and
check `v` is 1. Connect to `address` with the header `Authorization: Bearer <key>`.
