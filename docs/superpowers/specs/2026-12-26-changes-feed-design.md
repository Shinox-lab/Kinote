# Changes feed

`kinote_changes` tells a program that keeps a copy of pages what changed since it last asked. What an app sees is in
`docs/agent-results.md`, "Following changes". This note is about why it works that way.

## Decisions

- **Triggers write it** (migration 0065), not the code that changes pages. Pages, files and versions are written in
  some forty places; one that forgot would be a change nobody hears of.
- **Read in transaction order, below the oldest one still running.** Row ids and times are given out before commit, so
  a slow transaction's row turns up behind newer ones, and a cursor past those would skip it. Each row has its
  transaction id, and a reader only gets rows of transactions older than every one still open. The price: a long write
  transaction, of any workspace, holds the feed back until it ends. `changesFeed.pg.test.ts` fails without this.
- **A row says what happened, not what it became.** Titles, places and states are read at the time of the call. The
  reader ends up with what is true, and a title is never shown to someone who may no longer see the page.
- **The cursor names the spaces it was made for** (as a hash). When those change, what the reader missed is not in the
  feed, so it has to list again.
- **Who did it** comes from the version's contributors for an edit. For the rest it comes from the audit row written in
  the same transaction, which a trigger copies onto the change.
- **An empty poll is not logged.** One program polling every 20 seconds would add 4,320 log rows a day.
- **No webhook.** It would need its own keys, retries and an endpoint on the other side, for a gain of seconds.

Rows are kept 91 days and cursors 90, so a cursor never points at rows that were cleared. The worker clears them daily.
