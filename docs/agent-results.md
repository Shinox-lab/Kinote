# Agent results

What Kinote's MCP tools give back besides their text, so an app connected to Kinote can act on fields instead of
reading sentences. Everything here is guaranteed: a change to it is a breaking change.

## Structured results

The page tools return `structuredContent` next to their text, and list its shape as the tool's `outputSchema` in
`tools/list`. A refused call is `isError: true` text with no structured part, except a version conflict (below). A
client built on the MCP SDK checks each result against the listed schema.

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
| `kinote_create` | `{ page_id, title, space_id, parent_id, version, state, created, review_id, review_url }` |
| `kinote_edit` | `{ page_id, version, state, review_id, review_url, edits: [{ label, result: 'applied' \| 'suggested' \| 'refused', detail, suggestion_id }] }` |
| `kinote_replace_page` | `{ page_id, result: 'replaced' \| 'unchanged', title, version, state, markdown, review_id, review_url }`, or a version conflict |
| `kinote_delete` | `{ page_id, result: 'deleted' \| 'requested', review_id, review_url }`, or a version conflict |
| `kinote_move`, `kinote_restore` | `{ page_id, space_id, parent_id, version, state, review_id, review_url }` |
| `kinote_read` (every level, every part of a paged read) | `{ page_id, kind, title, space_id, version, state, indexed_version }`; level `markdown` adds `parent_id, markdown, formatting_lost, unsaved_changes` |
| `kinote_replace` | `{ page_id, version, status, state, review_id, review_url }`, or for an upload link `{ page_id, upload_id, url, expires_at }` |
| `kinote_whoami` | see below |
| `kinote_changes` | `{ changes: [...], next_cursor, has_more }`, see "Following changes" |

`version` is the latest version number (null for a page with none); `indexed_version` is the searchable one (null if
none). `kinote_restore` puts a page back in search (`state: 'indexing'`, a new `version`) when it was there before it
was deleted, its last text was approved, and the agent's changes need no review. Otherwise `state` is `withdrawn` until
a person puts it back in.

`kinote_capture` and `kinote_upload` answer before Kinote decides where things go, so nothing is held when they
reply. Follow a capture with `kinote_capture_action`.

## Keeping a copy of a page

For a program that shows and changes pages in a screen of its own.

**Read** with `kinote_read` level `markdown`: the last saved version, whole. The text and `version` always belong
together. What someone is typing now is not in it; `unsaved_changes` says so. This level has its own allowance, 60
calls a minute for each agent, apart from search.

**Write** with `kinote_replace_page { page_id, base_version, title?, markdown }`, where `base_version` is the version
you read (null for a page with none). Leave `title` out to keep it.

- Unsaved typing becomes a version first, as the person who typed it, so it counts as a change.
- A page at another version is not written. The result is `isError: true` with

  ```
  { page_id, error: 'version_conflict', current: { version, title, markdown } }
  ```

  Merge, then send again with `current.version`.
- The same title and text as the page has now is `unchanged`, whatever `base_version` says, so a retry is safe.
- Blocks whose text did not change keep their id, comments and formatting. A changed block of the same type keeps the
  id.
- Review holds the change where it holds the agent's other changes. A person's recent edit does not: the version check
  replaces that protection.
- A page takes 1,000,000 characters. Writes share the 30 a minute of `kinote_edit`.

**Store the `markdown` Kinote returns, not what you sent.** Kinote writes Markdown its own way (`- one` becomes
`* one`), and from then on it is stable: sending it back changes nothing. A single line break becomes a space (end the
line with `\` to keep it), `<br>` is dropped, and an image on another site becomes a link.

**Formatting that is not in Markdown** (colours, underline, alignment, indents, image captions, drawings) stays in the
blocks you do not change. `formatting_lost: true` says the page has some.

**Create** with `client_ref`, your own id for the page: a retry answers the page the first call made (`created:
false`) instead of making another. References are per agent. If that page was deleted since, the call is refused.

**Delete** with `base_version` to delete only the version you know. A page changed since stays, with the same version
conflict.

### Following changes

`kinote_changes { cursor, limit }` answers what happened since `cursor`, oldest first, up to 200 entries (100 unless you
ask otherwise):

```
{ changes: [{ type, kind: 'page' | 'file', page_id, title, parent_id, folder, version, state, error, at, by }],
  next_cursor, has_more }
```

1. Call with `cursor: null`. It lists every page and file as it is now, as `type: 'listed'`. Go on with `next_cursor`
   while `has_more` is true. When it is false the list is complete: anything you hold that was not in it is gone.
2. Store `next_cursor`, and call with it every 20 seconds or so. Save your own changes and the cursor together, so a
   crash in between repeats entries instead of losing them.
3. For a page whose `version` is not the one you have, read it with level `markdown`.

- `type`: `created`, `edited`, `renamed`, `moved`, `deleted`, `restored`, or `state_changed` (approved, searchable,
  failed and so on). One save is usually two entries: `edited`, then `state_changed` once it is searchable.
- **`title`, `parent_id`, `folder`, `version` and `state` are as they are now**, not as they were at the change. Two
  edits since your last call are two entries with the same, newest version. `state` is `deleted` for a page that is
  deleted now.
- `folder` is the top page above it. For a partner's client it is the nearest of the account's folders.
- `by`: `this_agent` (any key of the calling agent), `person`, or `other` (another agent, a connected source, Kinote).
  An edit a person took part in says `person`. So skip only `this_agent` entries, and never `listed` ones.
- `error` says why a file is `failed`.
- An entry can come twice, for instance when a call is repeated. None is left out.
- A page moved to a space you cannot read is `deleted`, with no title or place; moved back, it is `created`.
- `isError: true` with `{ error: 'cursor_expired' }` means start again with `null`: the cursor is over 90 days old, the
  spaces you can read changed, or Kinote was put back from a backup.

What someone types is in the feed once it is saved as a version: 2 minutes after they stop, or the delay set on the
space (20 seconds for a partner's clients). It shares the 60 calls a minute of level `markdown`. Calls that find nothing
are not in the agent's log.

### Limits to know

A page a person emptied has no version of its own, so a replace from the version before it is written, and emptying it is not in the
feed. Text typed into a block in the instant it is replaced can be lost, as with `kinote_edit`.

## The review marker

Whenever review holds a change, the text contains:

```
waiting for review (review <first 8 characters of review_id>)
```

For example:

```
Created "Opening hours" (7fefbb96) under "Typed topics" — waiting for review (review 1a2b3c4d).
```

It appears exactly when `review_id` is set: on `kinote_create`, `kinote_edit`, `kinote_replace_page`, `kinote_move`, `kinote_delete` (a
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
