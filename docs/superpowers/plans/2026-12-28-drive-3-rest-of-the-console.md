# The Rest of the Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every screen of the console has one frame, one set of words for what state a thing is in, one way to find things, and one panel beside it.

**Architecture:** Web only, but for four small things on the server: `POST /spaces/:id/restore`, `PATCH /me`, `reviewedByName` beside a page's and a file's latest version, and nothing else. The server's badges, statuses and attention reasons stay as they are; one file in the console (`lib/states.ts`) turns them into words, one (`lib/when.ts`) turns times into words, one (`lib/tabTitle.ts`) names the tab. The frame is `AppTopBar` with the crumbs, the one main action and one ⋯; the panel on the right is one component that makes room for itself.

**Tech Stack:** As it is. No new library.

**Spec:** `docs/superpowers/specs/2026-12-27-drive-and-wiki-design.md`, Part 3 (3.1–3.4), "Agents and partners" and "Rules for the build".

## Global Constraints

- Words people see: Saved, Draft, Waiting for review, Approved, Not approved, Not in search, Trash, Delete, Restore. Never archive (but for a space), index, slug (but in a space's settings, "Address"), withdrawn, version status names, document, Inbox, passage.
- The API's states do not change; only the words do. Agents' tools, the partner API, source sync and capture keep names, inputs and answers. New people routes go in `ALLOWED_ROUTES` or are refused to a partner's people on purpose.
- Database changes: none.
- Everything can be done by keyboard; a menu closes on Escape, Tab and a click elsewhere; a message is read out by a screen reader.
- Tests first. Browser tests at computer and phone size. `main` works after every task.
- The repository is public: no client, price or production detail.

## Review Focus

- Ctrl/Cmd+K while a dialog, a menu or a drawing is open, or with words selected in the text: no second layer opens, and the link still works. (Task 3)
- A viewer opening a page that waits for review: they read the live text, and must not be told of drafts, notes or reviewers they had no sight of before. (Task 2)
- Typing, losing the connection, and coming back: never "Saved" while something typed has not reached the server. (Task 2)
- Leaving a settings screen with unsaved text by a tab, the ✕, Escape, a click beside it, Back, or closing the browser. (Task 5)
- A space restored after another took its address or name; a space whose pages were in Trash before it was archived. (Task 5)

---

### Task 1: One frame

**Files:** Create `apps/web/src/lib/{when,tabTitle}.ts`, `components/{When,NotHere}.tsx`. Modify `components/{AppTopBar,LifecycleMenu,FileMenu,AddMenu,PagePeek,SpaceCard}.tsx`, `components/ui/Menu.tsx`, `components/sidebar/{AccountRow,WorkspaceMenu}.tsx`, `components/drive/Crumbs.tsx`, `lib/pageUi.ts`, every `routes/*.tsx`, `viewers/GridCraftEditor.tsx`. Test `apps/web/test/{when,tabTitle,menuItems}.test.ts`, `e2e/frame.spec.ts`.

**Produces:** `when(iso, now?): string`, `whenInText(iso, now?)`, `exactly(iso): string`, `day(iso): string`; `<When iso prefix? />`; `useTabTitle(title: string | undefined)`; `<NotHere what="page"|"file"|"space" />`; `MenuItem` gains `group?: string` (a heading above it) and `icon?`.

- [ ] Dates: under a minute "Just now"; under an hour "5 min ago"; earlier today "3 h ago"; "Yesterday"; "12 Dec"; "12 Dec 2025"; a time ahead by its day. The exact time on hover, and it moves on while the tab is open. Replaces `relativeTime` (both), `changedWhen`, `whenLabel`, `dayLabel` and every `toLocale*` of a date.
- [ ] Tab titles: the thing's name, then " · Kinote"; an open preview's name while it is open; the screen's name elsewhere.
- [ ] Two widths: Reading (720 px) for pages, Home, Search, Notifications, Capture; Full for spaces, folders, files, reviews, Trash. "Page width" in the account menu offers Reading and Full (a stored "wide" reads as Full). A folder without text is Full like a space, decided when it opens, so nothing jumps while its first words are typed.
- [ ] The bar: crumbs, the main action, ⋯. "Search this space" and "Capture here" move into ⋯. One order everywhere: Rename, Move to…, Download, Copy link, Upload new version, Details, Comments, History, Update search now, Capture here, Search this space, Turn into…, Take out of search…, Delete. The page beside the list has the same menu. On a phone: menu, the short title, New as "+", ⋯; the way up is a small link above the title.
- [ ] `AddMenu`, the account and workspace menus use `Menu`. `window.confirm` and the inline questions (archive a space, leave a workspace, restore a version) use `ConfirmDialog`. Notices in the middle of a screen (reviews, file) become messages.
- [ ] A missing page, file or space: "This page isn't here, or you don't have access", with a link to Home. Commit.

### Task 2: Plain states

**Files:** Create `apps/web/src/lib/states.ts`, `components/State.tsx`. Modify `PageStatus.tsx`, `PagePresence.tsx`, `Badge.tsx` (gone), `lib/{pageStatus,wiki,fileUi,history,updates,drive}.ts`, `HistoryDrawer`, `ChangesList`, `FileVersions`, `FileRail`, `routes/{page,file,workspace-home,reviews,notifications}.tsx`, `packages/contracts/src/index.ts`, `apps/api/src/routes/{pages,files}.ts`. Test `apps/web/test/states.test.ts`, `apps/api/test/reviewedByName.test.ts`, `e2e/states.spec.ts`.

**Produces:** `pageState(page, { reviewRequired, canEdit }): State`, `fileState(file, …): State` with `State = { word: string; tone: 'fine'|'wait'|'bad'|'quiet'; note?: string; next?: 'tryAgain'|'send' }`.

- [ ] The spec's table, word for word, for pages and files, from the badge, the latest and the indexed version.
- [ ] While typing "Saving…", then "Saved" (or "Draft"); without a connection "Offline: your changes are kept here", with Reconnect. Not for someone who can only read.
- [ ] "Not approved" says who and why. `reviewedByName` is null for someone who is no editor of the space.
- [ ] The chip and its box are gone: a word, and the one next step beside it (Send for review, Try again, Review). "Update search now" is in ⋯ where no review is needed. Changed blocks are coloured only while History › Changes is open.
- [ ] Home: "Needs attention" without `unindexed`; Updates in plain words. Commit.

### Task 3: Finding

**Files:** Create `apps/web/src/components/Finder.tsx`, `lib/finder.ts`. Modify `routes/layout.tsx`, `routes/search.tsx`, `components/sidebar/Sidebar.tsx`. Test `apps/web/test/finder.test.ts`, `e2e/finder.spec.ts`.

**Produces:** `finderRows({ q, recent, found, spaces }): FinderRow[]`, `opensFinder(e: KeyboardEvent, inTextWithWordsSelected: boolean, layerOpen: boolean): boolean`.

- [ ] Ctrl/Cmd+K anywhere: recent first while nothing is typed, then spaces, pages and files by name as typed, and last "Search inside everything for “lease”". Arrows, Enter, Ctrl+Enter in a new tab, Escape. An answer that comes late never replaces a newer one.
- [ ] With words selected in a page's text it makes a link, as before.
- [ ] Results read "Lease 2026.pdf, page 4", "Opening, under Lights"; "12 results in 5 pages and files"; no version numbers, no "passages". Commit.

### Task 4: One panel on the right

**Files:** Create `apps/web/src/components/SidePanel.tsx`, `components/HistoryPanel.tsx` (from `HistoryDrawer`). Modify `routes/{page,file,layout}.tsx`, `CommentsPanel`, `DetailsPanel`, `FileRail` (gone), `FolderContents`, `PreviewOverlay`, `lib/pageUi.ts`. Test `e2e/panel.spec.ts`, `apps/web/test/pageUi.test.ts`.

**Produces:** `<SidePanel title tabs? tab onTab onClose>`; `openPanel(id, 'details'|'comments'|'history')`, `usePanel(id)`.

- [ ] Details, Comments and History in one place, one at a time, with tabs between them; a file has Details and History. From 1200 px up the screen makes room; below, it lies over it; on a phone it is the whole screen. Escape closes it and gives the focus back.
- [ ] Editors find what search reads of a file under Details, closed at first. `?comments=1` and links to a version still work. Commit.

### Task 5: Smaller things

**Files:** Modify `apps/api/src/routes/{foundations,auth}.ts`, `server.ts`, `packages/contracts/src/index.ts`, `apps/web/src/components/{SpaceCard,CommentsPanel}.tsx`, `components/capture/CaptureBox.tsx`, `routes/{account,sign-in}.tsx`, `routes/admin/*`. Create `apps/web/src/lib/useUnsaved.tsx`. Test `apps/api/test/{spaceRestore,ownName}.test.ts`, `apps/web/test/captureFiles.test.ts`, `e2e/smaller.spec.ts`.

- [ ] `POST /api/v1/spaces/:id/restore` (admins; audited; refused for a partner account's spaces as archiving is), offered in the list of spaces.
- [ ] `PATCH /api/v1/me {name}` (1–200 characters, trimmed; refused for a partner's people), on the account screen; the name changes everywhere at once.
- [ ] Settings: switches and choices save at once and say "Saved"; text has Save, and leaving with unsaved text asks.
- [ ] Capture takes chosen, dropped and pasted files, several at once: the text goes with the first, each other file is a capture of its own.
- [ ] Comments: "Add a comment" in the panel, on the selected text, or on the line the cursor is in.
- [ ] "Create an account" only when `signUpMode` is `open`, or when someone comes from an invitation. Commit.

### Task 6: Look, and the whole of it

- [ ] Every screen, on a computer and a phone, light and dark; fix what looks wrong. Search the console for the words that must not be there.
- [ ] `README.md` and `docs/operations.md` where they name old words or screens. Whole suite and browser tests. Commit.
