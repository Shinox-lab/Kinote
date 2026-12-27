# Drive, part 2: pictures and previews. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A picture on a page looks like a picture and can be sized and placed; lists show small pictures; Kinote knows where a file is used.

**Architecture:** New properties go on the existing `fileEmbed` block, guarded by an editor format number that old tabs lack. `page_files`
lists the files each page shows, written with the page. Thumbnails are made by the extractor service in a process of their own, asked
by the worker, stored beside the version and given out by the version's own access rule.

**Tech Stack:** as part 1, and in the extractor Pillow and pypdfium2 (both already installed there by Docling).

**Spec:** `docs/superpowers/specs/2026-12-27-drive-and-wiki-design.md`, sections 2.1 to 2.4.

## Global Constraints

- Everything under "Global Constraints" of the part 1 plan holds here.
- Task 1 must be live before Task 3 is: they may not go out in the same release.
- Every new block property has a default, so stored pages do not change.
- No picture is fetched from another site. The content security policy is not touched.
- Thumbnails: 320 and 640 pixels, WebP, upright, no metadata; none above 50 megapixels. Failing to make one never marks a file failed.
- Agents' tools and the partner API answer as before (a caption, where there is one, is the link's text in Markdown).

## Review Focus

- A tab from before the release that reconnects while only some services are new: its edits are refused, never dropped unseen. (Task 1)
- A file shown on a page the person may not see: neither its name nor how many such pages. (Task 2)
- Two people sizing one picture, or one removing it while the other uploads a replacement. (Task 3)
- A picture that claims to be tiny and unpacks to gigabytes; a PDF that never finishes. (Task 4)
- Copying from Word, Excel, a browser picture and a file manager each put a different mix on the clipboard. (Task 3)

---

### Task 1: Old tabs may not write

**Files:** Modify `packages/contracts/src/editor.ts` and `index.ts`, `apps/api/src/routes/pages.ts` (`issueCollabToken`), `apps/api/src/server.ts`,
`apps/collab/src/server.ts`, `apps/web/src/lib/{api,collab,useLivePage}.ts`, `apps/web/src/routes/page.tsx`, `apps/collab/load/editor.ts`,
`apps/collab/test/support/wsClient.ts`. Test `apps/collab/test/editorFormat.test.ts`, `apps/api/test/editorFormat.test.ts`, `apps/web/test/editorFormat.test.tsx`.

**Produces:** `EDITOR_FORMAT: number` (1 here; a tab that says nothing is 1). `POST /pages/:id/collab-token` takes `{ format?: number }`; an older
one answers `{ access: 'read', outdated: true }`. The collab server reads `?format=` from the socket's address and refuses a *write* token
from an older tab (it asks again, and gets a read one). `LivePage.outdated: boolean`, `LivePage.unsaved: boolean`.

- [ ] API test: with the format raised by one, a caller without a format gets `read` and `outdated: true`, and one with it gets `write`.
- [ ] Collab test: a write token without the format is refused; a read token without it syncs, and its edits change nothing stored; with it, edits store.
- [ ] Web: a banner over the page, "Kinote was updated. Reload to go on editing.", with Reload; when edits were still unsent also
  "What you typed in the last moments is not saved yet. Copy it before you reload." with Copy text. The text stays on the screen.
- [ ] Commit on its own: it can be released before the rest.

### Task 2: Where a file is used

**Files:** Create `packages/db/migrations/0071_page_files.sql`, `packages/core/src/pageFiles.ts`, `apps/api/src/routes/usedOn.ts`, `apps/worker/src/pageFilesSweep.ts`.
Modify the schema, `apps/collab/src/server.ts` (store), `apps/api/src/routes/contents.ts`, `server.ts`, `partnerPeople.ts`, `apps/worker/src/main.ts`,
`apps/web/src/lib/{drive,useContentsActions,queries,api}`, `DetailsPanel.tsx`, `FileEmbedView.tsx`.
Test `packages/core/test/pageFiles.test.ts`, `apps/api/test/usedOn.test.ts`, `apps/worker/test/pageFilesSweep.test.ts`, `apps/collab/test/persistence.test.ts`.

**Produces:**
- `page_files (tenant_id, page_id → documents ON DELETE CASCADE, file_id, PRIMARY KEY (page_id, file_id))`, index `(tenant_id, file_id)`, row level security.
- `pages.files_listed_at timestamptz`: a list is current when it is not older than `live_updated_at`, so a page stored by the previous version is listed again.
- `listPageFiles(tx, tenantId, pageId, ydoc)`; `settlePageFiles(tx, tenantId, pageIds)`.
- `POST /contents/used-on { ids } → { pages: { id, title, spaceId }[] (≤20), count, hidden: boolean }`: live pages showing any of these files or a file
  inside these folders, leaving out pages that are themselves among or inside them. `hidden` says only that there are others.

- [ ] Tests: storing a page lists its files and drops ones taken out; a page of the previous version is listed by the sweep; another
  workspace's rows are never seen; a viewer, an editor, an agent's Inbox page and a partner's person get only what they may open, else `hidden`.
- [ ] `inText` comes from `page_files`. The question before deleting says "Shown on “A”", "Shown on “A” and 2 more pages", with "and pages you can't see".
- [ ] Details has "Shown on" with links. A page showing a file that is in Trash says "This file is in Trash", with Restore for editors.
- [ ] Commit.

### Task 3: Pictures and files in text

**Files:** Modify `packages/contracts/src/editor.ts`, `packages/shared/src/editorSchema.ts`, `packages/core/src/export/pageMarkdown.ts`,
`apps/api/src/routes/connections.ts`, `apps/web/src/components/editor/{schema.tsx,FileEmbedView.tsx,filePaste.ts,menus.tsx}`, `Editor.tsx`.
Create `apps/web/src/components/editor/PictureView.tsx`, `apps/web/src/lib/picture.ts`, `apps/web/src/components/drive/FilePicker.tsx`.
Test `packages/shared/test/editorSchema.test.ts`, `packages/core/test/export.pageMarkdown.test.ts`, `apps/api/test/find.test.ts`, `apps/web/test/picture.test.ts`, `e2e/pictures.spec.ts`.

**Produces:**
- `fileEmbed` properties: `width: 0` (percent of the text's width, 10 to 100; 0 is the picture's own size), `align: 'left' | 'center' | 'right'`, `caption: ''`, `open: false`. `EDITOR_FORMAT = 2`.
- `GET /find?q=&type=picture|file|page|any`: up to 20 pages and files by name, live ones the person may open, best match first (`{ id, kind, title, icon, spaceId, within }`). Ctrl+K uses it in part 3.
- `pastedText(data: DataTransfer): 'text' | 'files' | 'other'`; `clampWidth(n)`; `PICTURE_SIZES = { Small: 33, Medium: 60, Full: 100 }`.

- [ ] Tests: old blocks parse with the defaults; Markdown and export use the caption as the picture's text; `find` leaks nothing (viewer, other people's unplaced things, Trash).
- [ ] The picture: no card; edges drag; ⋯ menu with sizes, sides, Add caption, Open, Replace, Download, Remove from text; caption under it; ← and →
  size it by 5 while it is chosen; click while reading and double click while editing open it large; Replace puts a new file in its place here only.
- [ ] Other files: a card with Show preview, kept with the page for editors and only on the screen for readers.
- [ ] The `/` menu has Upload a picture, Picture from Kinote, Upload a file, File from Kinote; the blocks that take a web address are gone.
- [ ] Pasting: words with a picture paste the words; a copied picture or file pastes the file; pictures inside pasted web text are left out.
- [ ] Browser tests of these at both sizes. Commit.

### Task 4: Small pictures

**Files:** Create `apps/extractor/app/thumbnails.py`, `apps/extractor/tests/test_thumbnails.py`, `packages/core/src/files/thumbnails.ts`, `packages/db/migrations/0072_thumbnails.sql`,
`apps/worker/src/thumbnailSweep.ts`, `apps/web/src/components/Thumbnail.tsx`. Modify `apps/extractor/app/main.py`, `requirements.txt`, `extractor.ts`, `versions.ts`, `registry.ts`, `main.ts`,
`files.ts`, `server.ts`, `partnerPeople.ts`, `contents.ts` and its contract, `ContentsRow.tsx`, `PictureView.tsx`, `PreviewOverlay.tsx`.

**Produces:** `versions.thumbnail 'ready' | 'none' | null` (null: not tried). Extractor `POST /thumbnails` (`x-file-type`) → multipart-free JSON `{ "320": base64, "640": base64 }`,
422 when there is none to make. `Extractor.thumbnails(input): Promise<Record<320 | 640, Uint8Array> | null>`. Queue `file.thumbnail`. Keys `files/{document}/{version}/thumb-{size}.webp`.
`GET /versions/:id/thumbnail?size=320|640`. `ContentsItem.thumbnail: 'ready' | 'none' | null`, `FileVersion.thumbnail` the same.

- [ ] Python tests: PNG, JPEG turned by its camera note, animated GIF (first frame), transparent WebP, PDF first page; a 60 megapixel picture, a broken
  file and one that runs past its time give none; the result carries no EXIF; a small picture is not made larger.
- [ ] The work runs in a child process with a time and a memory limit.
- [ ] Worker tests: ready, none, an extractor that is away leaves null and the file's state alone; the sweep does the newest five a minute.
- [ ] API tests: the version's own rule for viewer, editor, other workspace, partner's person.
- [ ] Grid shows them, a picture on a page and in the preview shows its 640 until the whole one is there. Commit.

### Task 5: Pictures in Word and Markdown previews

**Files:** Modify `apps/web/src/viewers/{docx.ts,DocxViewer.tsx,MarkdownViewer.tsx,sanitize.ts,Html.tsx,PptxViewer.tsx,FileViewer.tsx}`. Test `apps/web/test/{docx,sanitize,markdownPictures}.test.ts`.

- [ ] Word: PNG, JPEG, GIF and WebP by their first bytes, up to 100 pictures and 30 MB in all, shown from object addresses; anything else is left out.
- [ ] Only the viewers may keep `<img>`, and only with an object address they made. Markup inside a file can never bring one.
- [ ] Markdown: a relative path shows the file of that name in the same folder. A web picture says "Picture from the web, not shown: alt". A missing one says "Picture not found in this folder: name".
- [ ] PowerPoint: "Only the words are shown here. Download to see the slides." Commit.

### Task 6: Look, and the whole of it

- [ ] Look at every changed screen, on a computer and a phone, light and dark, and fix what looks wrong.
- [ ] `docs/operations.md`: thumbnails, the order of the two releases, the sweeps. Whole suite and browser tests. Commit.
