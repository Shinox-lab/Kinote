# Drive, part 1: the drive screen and uploads. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every space opens as a folder of pages and files that people can fill, tidy, delete from and undo.

**Architecture:** A folder is a page; no new document kind. The server gains one listing (`contents`), bulk move, Trash with
restore "as it was", folder creation and a streamed zip. The console gains a folder screen, one upload queue that runs three
at a time with progress, and shared menu, dialog, picker and message pieces that part 3 reuses.

**Tech Stack:** Fastify, Drizzle, Postgres (PGlite in tests), React 19, TanStack Router and Query, Tailwind 4, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-27-drive-and-wiki-design.md`, sections 1.1 to 1.9.

## Global Constraints

- Words people see: Trash, Delete, Restore, Saved, Draft, Waiting for review, Approved. Never archive, index, slug, withdrawn, document, Inbox.
- Bulk calls take up to 200 ids. Uploads: 3 at a time per tab; 120 a minute per person; 12 at once per process; 50 MB each.
- Folder upload: 2,000 files, 20 levels. Zip: 500 files or 1 GB. Undo message: 10 seconds.
- Agents' tools, partner API, source sync and capture keep names, inputs and answers.
- Database changes only add. Migrations are hand-written, with an entry in `meta/_journal.json`.
- A new route for people is added to `ALLOWED_ROUTES` (`apps/api/src/auth/partnerPeople.ts`) in the same task.
- Tests: `npx vitest run <files>`; whole suite with `--maxWorkers=4` under a memory cap; browser tests with `pnpm e2e:local`.
- Two tests fail on `main` already: `releaseCompose.test.ts` (left alone) and `linkSites.test.ts` (settled in Task 9).

## Review Focus

- Someone else changes the folder while it is open or being acted on: the action succeeds or fails per item and says which. (Tasks 2, 3)
- A lost reply after the server stored the file: the retry must not make a second copy. (Task 4)
- Names that differ only in case, contain `/`, or repeat inside one drop. (Tasks 4, 7)
- Restore when the folder was deleted, moved to another space, or review was switched on meanwhile. (Task 3)
- Zip of a folder holding two items of the same name, or names Windows refuses. (Task 5)

---

### Task 1: What a page holds (`has_text`), and emptying a page

**Files:** Create `packages/core/src/pageContent.ts`, `packages/db/migrations/0070_drive.sql`. Modify the `pages` and `documents` schema,
`apps/collab/src/server.ts` (store), `createPage`, `packages/core/src/snapshot.ts`, `apps/api/src/pages/badge.ts`, the tree and attention queries.
Test `packages/core/test/pageContent.test.ts`, `apps/api/test/emptyPages.test.ts`.

**Interfaces, produces:**
- `pageHasText(ydoc: Y.Doc): boolean` (any text, or any block other than an empty paragraph, or a field value); `embeddedFileIds(ydoc: Y.Doc): string[]`
- `pages.has_text boolean` (null: not worked out yet); `settleHasText(tx, tenantId, ids): Promise<Map<string, boolean>>` works out and stores the nulls.
- Migration 0070 also adds what Task 3 needs: `documents.trash_id uuid`, `documents.trashed_by_type text`, `documents.trashed_by uuid`,
  `versions.withdrawn_from text` (what a version was before deleting or emptying took it out), index `documents_trash_idx (tenant_id, archived_at) WHERE archived_at IS NOT NULL`.

- [ ] Tests: empty document and one of empty paragraphs hold nothing; a word, a file block, a drawing and a field value each count.
- [ ] Tests: an empty page has no dot in the tree and is not in `attention`, in a space with and without review; an emptied page's chunks are gone,
  `indexed_version_id` is null and nothing waits for review; typing the same words again makes a new version.
- [ ] Implement. Emptying is in `takePageSnapshot` (not `manual`): live versions become `withdrawn` with `withdrawn_from` set, chunks and placement rows go.
  Such a latest version never counts as "same as latest". (Not `superseded`: that hands its authors on, and none of them could approve again.)
- [ ] Run both files and `snapshot`, `badge`, `attention` tests. Commit.

### Task 2: The contents of a folder, and moving many

**Files:** Create `packages/contracts/src/contents.ts`, `apps/api/src/routes/contents.ts`. Modify `server.ts`, `partnerPeople.ts`.
Test `apps/api/test/contents.test.ts`, `apps/api/test/contentsMove.test.ts`.

**Interfaces, produces:**
- `GET /api/v1/spaces/:id/contents?parent=<id>` → `{ space: { id, name, slug, myRole }, path: { id, title, icon }[], items: ContentsItem[] }`
- `ContentsItem = { id, kind, title, icon, hasText, itemsInside, inText, state, changedAt, changedBy: string | null, versionId, sizeBytes, contentHash, fixed, fromSource, isCollection }`
- `ContentsState = 'ok' | 'draft' | 'review' | 'reading' | 'failed' | 'unreadable' | 'rejected' | 'paused' | 'removed' | 'hidden'`
- `POST /api/v1/contents/move { ids, target_space_id, target_parent_id }` → `{ moved: { id, title, fromSpaceId, fromParentId, canUndo }[], failed: { id, title, error, message }[] }`
- `POST /api/v1/contents/folders { space_id, parent_id, name, client_ref? }` → `DocumentSummary`, with a free address

- [ ] Tests, listing: path and items of a nested folder; only live items; viewer gets a file's published version's size, date and hash, nothing of a
  waiting one; Inbox lists only own items; a parent in another space, deleted or invisible is 404 `parent_not_found`; `inText` for a file in the parent's text.
- [ ] Tests, move: mixed pages and files; an item under another selected one moves with it; one refusal leaves the rest moved; more than 200 is 400;
  `canUndo` false into review without the right to approve, and out of it; a cycle is refused by name.
- [ ] Tests, folder: two of the same name get different addresses; the same `client_ref` twice gives one page.
- [ ] Implement: the move calls `movePage` and `moveFile` one at a time. Commit.

### Task 3: Trash

**Files:** Create `packages/core/src/trash.ts`, `apps/api/src/routes/trash.ts`. Modify `archivePageTx`, `archiveFile`, both restores. Test `apps/api/test/trash.test.ts`.

**Interfaces, produces:**
- `trash_id` is the id of the item that was deleted, on it and on everything the same delete took. Restoring clears it.
- `POST /api/v1/contents/trash { ids }` → `{ trashed: { id, title, itemsInside }[], failed: { id, title, error, message }[] }`
- `GET /api/v1/trash` → `{ items: { id, kind, title, icon, spaceId, spaceName, folder: string | null, deletedAt, deletedBy: string | null, itemsInside }[] }`
- `POST /api/v1/trash/restore { ids }` → `{ restored: { id, title, spaceId, parentId, place, waiting }[], failed: [...] }`

- [ ] Tests, delete: contents at any depth go, are out of search and listed as one item; an item deleted earlier keeps its own entry; a fixed folder inside
  stops the whole item and is named; a viewer is refused; `POST /pages/:id/archive` still answers `has_children`.
- [ ] Tests, restore: exactly what that delete took; to its folder, or the top when that is gone, saying where; an indexed version is queued again; a version
  waiting for review waits again; text a reviewer took out stays out.
- [ ] Tests, review: in a space with review, someone who can approve, and the deleter within an hour, get it back as it was; an editor after that gets
  `waiting: true` and one version waiting; an agent never skips review.
- [ ] Tests, list: only spaces the person can edit, own items only in the Inbox, items deleted before this change included.
- [ ] Implement: deleting stores each live version's status in `versions.withdrawn_from`. Commit.

### Task 4: Uploads on the server

**Files:** Modify `detect.ts`, `routes/files.ts`, `uploads` limits in `server.ts` and config, `errors.ts`, `hybridSearch.ts`. Test `uploadAnyType.test.ts`, `fileVersionRestore.test.ts`, search tests.

**Interfaces, produces:**
- `detectAnyFile(name, input)`: as `detectFileTypeOf`, but what it refuses becomes `{ type: 'other', mimeType: 'application/octet-stream', extension, handling: 'stored' }`. Empty stays refused. Used only by the two console upload routes.
- `POST /files` takes `client_ref`: a repeat by the same person answers the file already made. `documents.client_ref` holds it.
- `POST /api/v1/files/:id/versions/:n/restore` → `UploadFileResponse`: a new version with that version's bytes.
- Search returns one passage for identical text.

- [ ] Tests: `.zip`, `.svg`, HTML named `.pdf`, and no extension are stored, answer `application/octet-stream`, `attachment` and `nosniff`, `inline=1` included; an
  agent's and a source's upload of the same is still refused; the same `client_ref` twice makes one file; restore in a review space waits.
- [ ] Implement, with specific sentences for `file_too_large`, `unsupported_file_type`, `managed_by_source`. Commit.

### Task 5: Zip download

**Files:** Create `apps/api/src/routes/contentsZip.ts`. Test `apps/api/test/contentsZip.test.ts`.

**Interfaces, produces:** `POST /api/v1/contents/zip { ids }` → `{ url, name, files, bytes }`, a one-minute signed link; `GET /api/v1/zip/:token` streams it. Limits answer `limit_reached`.

- [ ] Tests: folders kept, pages as Markdown, equal names get "(2)", unsafe names are cleaned; a viewer gets published versions only and
  `Not included.txt` names the rest; 501 files is refused before anything is sent; the link fails for another workspace, after a minute, and once access is removed.
- [ ] Implement, reusing the export's zip writer. Commit.

### Task 6: The upload queue and tray

**Files:** Rewrite `lib/uploadQueue.ts`, `lib/useUploads.tsx`; create `lib/sendFile.ts` (XMLHttpRequest), `components/drive/UploadTray.tsx`, `components/drive/NameClashDialog.tsx`,
`components/drive/DropLayer.tsx`; remove `UploadPanel`, `DropZone`. Test `apps/web/test/uploadQueue.test.ts`, `e2e/uploads.spec.ts`.

**Interfaces, produces:**
- `useUploads().add(files: PickedFile[], target: { spaceId, parentId, name })`, `PickedFile = { file: File; path: string[] }`
- `<DropTarget target={UploadTarget | null} label>` marks a region; the innermost one under the pointer wins; `DropLayer` shows its label and stops the browser opening files anywhere.
- `keepBothName(name, taken: Set<string>): string` → `Menu (2).pdf`

- [ ] Unit tests: three at a time; cancel; wait on 429 for `retry-after`; two retries when offline; batch line "Uploading 4 of 12 · 35%"; clashes ignore case and
  see names repeated inside the drop; same name and bytes is "Already here".
- [ ] Implement. Leaving with unfinished uploads asks. Commit.

### Task 7: The folder screen

**Files:** Create `components/drive/` (`FolderContents`, `ContentsRow`, `SelectionBar`, `NewMenu`, `FolderPicker`, `NewFolderInput`), `components/ui/` (`Menu`, `Dialog`, `Sheet`, `toast`), `lib/drive.ts`,
`lib/pickFolder.ts`, `lib/useContentsActions.ts`. Rewrite `routes/space.tsx`; add contents to `routes/page.tsx`. Test `apps/web/test/drive.test.ts`, `e2e/drive.spec.ts`.

**Interfaces, produces (lib/drive.ts, pure):** `sortContents(items, by, dir)`, `selectRange`, `toggleSelected`, `moveFocus`, `contentsShown(page, items)`, `folderPlan(picked)` (folders to make, parents first; skipped system files; limits).

- [ ] Unit tests for each; "2" sorts before "10"; pages before files in every order.
- [ ] Browser tests: make a folder, upload into it, rename, move with the picker, undo, delete with contents, undo, all with the keyboard; drop a folder of
  folders; a viewer sees no actions; phone size.
- [ ] Implement. Commit.

### Task 8: Trash screen, preview over the list, Details

**Files:** Create `routes/trash.tsx`, `components/drive/PreviewOverlay.tsx`, `components/drive/DetailsPanel.tsx`. Address: `?preview=<fileId>` on space and page routes; `/w/$tenantSlug/trash`.

- [ ] Browser tests: delete, find in Trash, restore, "Restored to Contracts"; preview, next, Esc, Back, a copied link; bring back an earlier version.
- [ ] Implement. Commit.

### Task 9: Sidebar and no Inbox

**Files:** Modify `SpacesSection.tsx`, `Sidebar.tsx`, `workspace-home.tsx`, search filters, every space select. Create `components/NeedsPlace.tsx`; `GET /api/v1/needs-place` in `contents.ts`.

- [ ] API tests: own Inbox items only, for an admin too. Browser tests: no "Inbox" on any screen; its address goes to Home; placing one from Home.
- [ ] Implement; the sidebar hides files unless asked. Settle `linkSites.test.ts`. Commit.

### Closing checks

- [ ] `npx tsc --noEmit`, web type-check and build, the whole suite, every browser test. Expected: only `releaseCompose` fails, as on `main`.
- [ ] Look at the screens at 1280 and 390 pixels wide, light and dark.
