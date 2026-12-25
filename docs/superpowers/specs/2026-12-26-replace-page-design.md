# Whole-page replace and exact reads

For a program connected to Kinote that shows and edits pages in its own screen while people edit the same pages in
Kinote. Neither side may silently overwrite the other.

What an app sees is in `docs/agent-results.md`, "Keeping a copy of a page". This note is about why it works that way.

## Decisions

- **The version number is the token.** A replace names the version it was made from. Before comparing, the page is
  *settled* (`apps/api/src/pages/settle.ts`): typing that is not a version yet becomes one, as the person who typed.
- **The write is checked again where it happens.** The API plans from the stored page and sends its fingerprint
  (`docFingerprint`) to the collab server, which applies the change in one transaction or refuses it. After a refusal
  the page is settled and compared again, so typing that arrives in between is a conflict, not a loss.
- **A read never saves.** Level `markdown` returns the last version and says when someone is typing. Saving on read
  would put half a sentence into search.
- **Blocks are matched by what they read back as**, not one to one (`packages/core/src/edit/replacePage.ts`). An image
  with a caption is two blocks once it has been through Markdown, and an indented paragraph loses its indent; matching
  one to one would rewrite both on every save. The plan is checked before it is used: if the kept and new blocks
  together do not read as the text that was sent, the whole page is written.
- **`unchanged` before the version check**, so a retry of a call that went through does not conflict with itself.
- **No protection window.** `kinote_edit` turns an edit of a block a person just changed into a suggestion, because it
  cannot know that the agent saw the change. Here the version check is that knowledge.
- **Restoring returns a page to search** if only the deletion took it out: `page.archived` records whether its last
  text was approved (`latestApproved`). Pages deleted before this was recorded come back withdrawn, as they did.

## Not covered

- A feed of changes: a program has to read a page to see that it changed.
- Files: `kinote_replace` already takes a `base_version`.
