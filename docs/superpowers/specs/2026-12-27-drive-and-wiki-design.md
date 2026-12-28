# Kinote as a drive and a wiki

Three parts, each shipped and useful alone: **1** the drive screen and uploads, **2** pictures and previews, **3** the rest
of the console. One design, one plan per part, several pull requests per plan.

## Why

People come to Kinote expecting Google Drive and a wiki. What they get is a list of links called "Pages", uploads that
go one at a time with no progress, files that land somewhere other than where they were dropped, a delete that refuses,
and pictures that cannot be sized. Small-business owners now sign in themselves, and nobody will train them.

**It worked if** a person who knows Google Drive can put a folder of files into Kinote, tidy it, undo a mistake and
write a page beside it, without asking anyone and without meeting the words "index", "slug", "archive" or "Inbox".

## Goals

- Every space opens as a folder. Files and pages sit together and are handled the same way.
- An upload never surprises: it goes where it was put, shows its progress, and says plainly what went wrong.
- Every change to files can be undone, or says beforehand that it cannot.
- It works with the keyboard and on a phone.

## Not goals

- Sharing outside the workspace, permissions per folder, or a desktop sync app. Access stays per space.
- Moving from BlockNote, or changing how pages are edited live.
- Changing what agents and the partner API do. Exceptions are listed under "Agents and partners".

## What would make this a failure

- Something readable by people who should not read it: contents left behind by a move, or a file waiting for approval
  handed out in a zip or as a thumbnail.
- A file silently replaced, renamed or lost.
- A drop that ends somewhere the screen did not say.

## Approaches

| | Trade-off |
|---|---|
| A. Improve the sidebar and leave the rest | Least work. The space screen stays a list of links, and a narrow tree is a poor place to manage files. |
| **B. Each space opens as a drive folder; a folder is a page (chosen)** | Uses what exists: pages already hold pages and files. The contents list must be clearly apart from the text. |
| C. Separate Files and Pages areas | Easy to explain, but files lose their place beside the page they belong to, which is why Kinote is a wiki. |

The owner picked B, then chose that **a folder is a page** and that **the Inbox goes from view**, and approved clickable
mockups of both.

## Ideas used throughout

- **A folder is a page.** No new kind of document. "New folder" makes a page with only a name; writing in it later is
  allowed and changes nothing else. One icon rule: a page with no text shows a folder icon unless it has an emoji, a
  page with text shows a page icon.
- **The words people see:** Trash, Delete, Restore, Saved, Draft, Waiting for review, Approved. Never "archive", "index",
  "slug", "withdrawn", "document", "Inbox". API names stay as they are.
- **An empty folder is not a problem.** A page with no text is never "Not indexed", never needs attention and never waits
  for review, in any space. Emptying a page that had text takes the old text out of search, without approval, as deleting
  it would: otherwise it would look clean while the old words were still found.
- **The server decides.** What the screen hides, the server also refuses. New routes are added to the list of what a
  partner's people may call, or left off it on purpose.

---

# Part 1: the drive screen and uploads

## 1.1 A move takes the contents along

Done first and on its own, because today it leaks: moving a page to another space left everything inside it in the old
one, readable and searchable there. A move now takes all of it (deleted items too), in one transaction, under the same
review rule as the page. A page whose address is taken
there gets a free one, the moved page included. People cannot carry off a partner's fixed
folder inside another page.

## 1.2 The folder screen

A space's address shows its top level. Opening a folder opens that page: its text above, its contents below.

```
Handbook  ›  Contracts                              [ Search this space ]  (+ New)  (List | Grid)  ⋯
Contracts
All signed contracts. The lease renews every March.          <- the page's text, edited as today

Contents · 12 items                                          Sort: Name ↑
☐  📁 2025                                 Yesterday    A. Tan
☐  📄 Lease 2026.pdf            In text    Today        A. Tan     1.2 MB   ⋯
```

- **Rows:** icon or thumbnail, name, "In text" when the page's text shows the file, state (only when it is not plain
  normal: Waiting for review, Reading…, Not in search), changed, by whom, size, ⋯. On a phone: name, changed and ⋯.
- **Order:** pages first, then files; by name by default, or by changed or size. The choice of order and of list or grid is
  kept per person in the browser. "Name" sorts "2" before "10". The sidebar keeps the order people dragged it into.
- **When the contents show:** always on a space and on a page with no text; on a page with text, only when it has contents.
  A page with text and no contents looks as it does today, and accepts drops.
- **Collections** keep their table for the pages in them. Their contents list shows only the files.
- **Empty folder:** "This folder is empty. Drop files here, or use + New."
- **+ New:** Folder, Page, Upload files, Upload folder, then what the menu offers today. A viewer does not see it.
- **The sidebar** shows spaces and pages, not files, with "Show files in the sidebar" in its menu for who wants them. The
  name opens; the arrow only expands, and is absent when there is nothing inside. Clicking a space opens it.
- **Loading:** the frame stays, with placeholder rows only on the first visit; later visits show the last known list and
  refresh it. 2,000 items in one folder must stay smooth.

**Data.** The tree has no size, date or person, and is polled, so it does not grow. A new
`GET /api/v1/spaces/:id/contents?parent=` answers one folder's items with what a row needs, plus the path to it. The
Inbox's rule (your own items) holds. A viewer's row for a file shows the published version's size and date, and a file with
nothing published shows as it does in the tree today. Pages are read live by viewers today, and that does not change.

## 1.3 Selecting and acting

| Do this | It does |
|---|---|
| Click a name | Opens: a page as a page, a file in the preview |
| Click elsewhere on the row, or its box; Space on a focused row | Selects |
| Shift, or Ctrl/Cmd, with a click | A range, or one more |
| Arrow keys, Home, End | Move the focus |
| Ctrl/Cmd+A, Esc | All, none |
| Enter, F2, Delete, Ctrl/Cmd+Z, `/` | Open, rename, delete, undo, search this space |

Keys act only when the list has the focus: never while typing, never while the page's text has the cursor. Rows are links,
so opening in a new tab works. The list is a proper grid for screen readers, says how many are selected, and puts the
focus on the next row after a delete.

With something selected, a bar replaces the heading: Move, Download, Delete, and "3 selected ✕". The ⋯ and right-click
menus act on the whole selection when the clicked row is part of it, else on that row alone.

**One file:** Open, Rename, Move to…, Download, Copy link, Upload new version, Details, Delete. **One page:** the same,
without the new version. **Several:** Move to…, Download, Delete. Only what the person may do is listed. A right click on
empty space gives + New.

**Phone:** tap opens; holding selects; ⋯ opens a sheet from the bottom. No dragging by touch: Move to… does it.

**Dragging rows** shows their name or "3 items" by the pointer, marks only places that would accept them, opens a
sidebar branch after a pause, and works onto rows, the sidebar and the path at the top.

## 1.4 Moving

Move to… opens a picker: search, recent places, then spaces and folders to walk through, and "New folder here". Places
the person cannot edit, the item itself and anything inside it are not offered. The same picker serves Home, "Needs a
place" and uploads.

- **To another space** the picker says, before the button is pressed, that the people in that space will be able to see
  the items and those only in this one will not.
- **Where review is needed** and the person cannot approve, it says the items leave search until someone approves them.
  This move offers no Undo, since undoing would not put them back in search. Nor does a move out of such a space by someone
  who cannot approve there: undoing it would send the items to review.
- **Afterwards:** "Moved 3 items to Contracts. Undo" for 10 seconds. The list changes at once and goes back if refused.

`POST /api/v1/contents/move` takes up to 200 ids and a place. Each item succeeds or fails alone, and the reply gives
where each was and why any was refused: "2 moved. Services could not be moved: it belongs to your website." An item
whose folder is also selected moves with the folder, not twice. A file from a source can be moved, as today, and then stays
where it was put. Two items may end up with the same name in one folder; a move never renames, replaces or asks.

## 1.5 Deleting and Trash

- **Delete** moves the items and everything inside them to Trash. A folder with contents asks first: "Delete Contracts and
  the 12 items inside?" Anything else goes at once, with "Undo" for 10 seconds.
- **A file shown in a page's text** also asks, naming up to three of the pages the person can see (Part 2 finds the rest).
- **Trash** is a row in the sidebar: every space's deleted items the person may restore, newest first, with where each was,
  who deleted it and when, and "and 12 items inside". Only the item that was deleted is listed, not its contents. It has
  search and restore; the same selection rules apply.
- **Restore** brings back exactly what that delete took: something deleted earlier from the same folder stays in Trash. It
  returns to its folder, or to the top of the space when that is gone, and says where. Text goes back into search as it
  was, unless a reviewer had taken it out. Where review is needed that holds for someone who can approve, and for whoever
  deleted it, within an hour (that is Undo). Otherwise it waits for review, and the message says so.
- **Nothing is erased automatically.** Things deleted before this appear in Trash too. Erasing for good is not included.
- A partner's fixed folder, or a folder holding one, cannot be deleted by people.

Each delete gets an id, kept on every document it took (`documents.trash_id`, with who did it). Documents deleted before
have none and restore one by one. `POST /api/v1/contents/trash` (up to 200 ids), `GET /api/v1/trash`, and
`POST /api/v1/trash/restore`. A delete is all or nothing per selected item: if one thing inside cannot be deleted, that
item stays whole and the message names what stopped it. The old routes keep their behaviour, including `has_children`.

## 1.6 Uploading

**Where files can be dropped.** Every screen of the console takes a drop and says where it will land before it is let go:

| Over | Label | Lands |
|---|---|---|
| A page's text | Show in text | Shown at that place, and kept in the page's contents |
| Anywhere else on a space or page | Add to *Contracts* | In that folder |
| A folder's row, the path, or the sidebar | Add to *2025* | In that one |
| A file's screen or preview | Add next to this file | In the file's folder |
| Home, and every other screen | Choose where to put it | The picker opens |

Where the person cannot edit, the label says so and the drop is refused. A file let go anywhere in Kinote never makes the
browser leave the page. Pasting files into a folder does the same as dropping them there.

**The tray** (bottom right; a bar at the bottom on a phone) shows one line for the batch, "Uploading 4 of 12 · 35%", which
opens to a row per file with progress, cancel, retry and a link. Finished batches fold up and leave by themselves; failed
files stay until dismissed. "Reading text" is not an upload: a stored file counts as finished. Moving around Kinote does not
stop uploads. Closing the tab with some unfinished asks first.

- Three at a time. Cancelling stops the transfer and leaves nothing behind.
- Too large is said before sending: "Video.mp4 is 80 MB. Files can be up to 50 MB."
- Told to wait by the server, the tray waits and carries on by itself. A lost connection retries twice, then offers Retry.
- Refusals are specific sentences, never "for security reasons".
- Defaults rise to fit this: 120 uploads a minute per person and 12 at once per process. Both stay settings.

**The same name in the same folder** (ignoring case) is asked about once, before anything is sent: Keep both, Replace, or
Skip, with "do this for all 4". Keep both names the new one "Menu (2).pdf". Replace adds a new version, so the old one is
kept; it is not offered for a file a source manages, nor when several files there have that name. The same name **and** the same bytes is "Already here", no question.

**An earlier version** of a file can be brought back from its versions, as for pages: it is added as the newest one, under
the space's review rule.

**The same file elsewhere in the space** no longer counts: it is stored where it was put. Search and answers then show one
result for identical text, not two.

**Folders.** Dropping or choosing a folder makes a page for each folder and keeps the shape, empty ones too. `.DS_Store`,
`Thumbs.db`, `desktop.ini` and `._*` are skipped. A folder whose name exists asks: add to it, make another ("Photos (2)"), or
skip. Up to 2,000 files and 20 levels at once; more is refused before anything is sent. Folders are made before their files, and a
cancelled batch keeps what has arrived.

**Any type of file** is accepted. The server still recognises types by their bytes. One it does not know, or whose contents
do not match its name, is stored as "other": no preview, no text, always sent as a download (`application/octet-stream`,
attachment, `nosniff`), never opened inside Kinote. That includes SVG. The list of types shown inside Kinote does not grow.
Empty files are still refused.

## 1.7 Preview

Opening a file from a list shows it over the list, with its name, Download, Details, ⋯ and a close button. ← and → go to the
next file in the order shown; Space or Esc closes it, except where the preview itself needs those keys. It is part of the
address, so Back closes it and a copied link opens the same thing. "Open full page" goes to the file's screen.

**Details** is a panel: where it is, type, size, who added it and when, versions, state, and where it is shown.

## 1.8 Downloading

One file downloads as today. Several, or a folder, come as a zip with folders kept and pages as Markdown. The zip holds only
what the person may have: for a viewer, published versions, of pages too, although the screen shows a page live. What is left out
is named in a text file in the zip. Up to 500 files or 1 GB; past that it says to
choose less or to use the workspace export. It is sent as it is made, so it is not stored anywhere.

## 1.9 No Inbox

- It leaves the sidebar, pickers, search filters and every other list. Its address goes to Home.
- **Home** gets "Needs a place": what capture could not place, and what is still in the Inbox. Each has Choose a place and
  Delete; several can be chosen at once. It is hidden when empty. Home in the sidebar shows how many wait.
- Only the person's own items are listed, admins included. Nothing is moved for anyone.
- Uploading from Home, or making a page there, asks for a place, with the last one used offered first.
- Underneath the Inbox stays, with its rule of being private to the creator. Capture and the API still use it.
- So Kinote has **no private area** for keeping drafts. A space with one member does that.

## Order of work

1. The move (1.1), with indexes for finding a page's contents.
2. Uploads: progress, several at once, cancel, reasons, where they land, same names, any type.
3. The folder screen, contents, sorting, selecting, keyboard, menus, picker, move and undo.
4. Delete with contents, Trash, restore.
5. Folder upload, zip download, the preview over the list, phone.
6. No Inbox.

---

# Part 2: pictures and previews

## 2.1 Pictures on a page

- A picture shows as a picture, without the card around it. Drag its edge to size it; small, medium and full from its menu;
  left, centre or right; a caption under it. Arrow keys size it when it is selected.
- Clicking it while reading, or double-clicking while editing, opens it large. The menu adds Replace, Download and Remove from text.
  Removing it from the text keeps the file in the contents.
- `/image` offers Upload and Choose from Kinote, not a web address, which could never load. Pasting text with a picture in
  it (as Word and Excel do) pastes the text.
- A PDF or other file in text is a card with "Show preview"; whether it is open is saved with the page.
- Size, place, caption and "open" are new properties of the existing file block, each with a default, so old pages do
  not change. They are written in history, in Markdown (the caption as the picture's text) and in exports.
- **An old tab must not wipe them.** A tab open since before the release does not know them. The live-editing server
  refuses a page's edits from a client older than the format, and the tab says "Kinote was updated. Reload to go on
  editing", without losing what is typed. This ships, and is live, before the first new property does.

## 2.2 Thumbnails

- For pictures and the first page of PDFs, made by the server at 320 and 640 pixels (WebP), turned the right way up and
  without the camera's or place's data. Other types show their icon.
- Made after upload, never holding it up. Existing files get theirs in the background, slowly. Failing to make one is not
  a failed file.
- A picture of more than 50 megapixels, or one that takes too long, gets no thumbnail. The work runs where a hostile file
  cannot take down the API.
- One belongs to one version and is given out under the same rule as that version.

## 2.3 Previews

- **Word:** its pictures show (PNG, JPEG, GIF and WebP, from the file itself).
- **Markdown:** a picture named by a relative path shows when a file of that name is in the same folder. One from the web
  is not fetched, and says so.
- **PowerPoint** stays text in this version, and says "Download to see the slides".

## 2.4 Where a file is used

Kinote records which pages show a file, kept up to date when a page is saved, and filled in once for existing pages. It
drives "In text", the Details panel, and the question before deleting: "Shown on 3 pages". Pages the person cannot see are
counted as "and pages you can't see", without number or name. A page showing a deleted file says "This file is in Trash", with
Restore for who may.

## Order of work

1. The check for old tabs, live before the rest. 2. Where a file is used. 3. Pictures on pages. 4. Thumbnails.
5. Word and Markdown pictures.

---

# Part 3: the rest of the console

## 3.1 Finding: Ctrl/Cmd+K

Opens anywhere: recent items first, then pages, files and spaces by name as you type, and last "Search inside everything for
'lease'". Inside a page's text with words selected, Ctrl+K still makes a link. Search results say "Lease 2026.pdf, page 4",
not passages and version numbers.

## 3.2 One frame

- **One header on every screen:** the path, the title, the main action and ⋯, in the same place, at one of two widths
  (reading or full). Page actions are in ⋯ in one order everywhere; the page beside the list has the same ones.
- **One panel on the right** for Details, Comments and History, one at a time.
- **One kind of menu, dialog and message.** Menus close on an outside click and Esc. The browser's own confirm box is gone.
  Messages appear in one place, are read out by screen readers, and stay 10 seconds when they offer Undo.
- **Tabs** are titled "Lease 2026.pdf · Kinote". **Dates** follow one rule: "5 min ago", "Yesterday", "12 Dec", "12 Dec 2025",
  with the exact time on hover.
- **On a phone** the top bar holds the menu, a short title and ⋯.

## 3.3 Plain states

| Now | Then |
|---|---|
| Unindexed changes, Saved (not indexed) | Saved |
| Indexing… | Saved |
| Pending review | Waiting for review |
| Changes not yet sent, in a space with review | Draft |
| Indexed, in a space with review | Approved |
| Approved, with newer changes waiting | Approved · changes waiting for review |
| Rejected | Not approved, with who and why |
| Index failed | Saved, but not in search. Try again |
| Text could not be read | Saved. Its text can't be searched |
| Indexing paused at the plan's limit | Saved. Search is paused: plan limit reached |
| Removed at source | Removed at source |
| Withdrawn | Not in search |

The page shows "Saving…" then "Saved" as people type, and "Offline: your changes are kept here" when the connection is lost. "Update
search now" is in ⋯ for editors. "Needs attention" on Home lists only failures and reviews, no longer pages that merely have not reached
search yet. The API's states do not change; only the words do.

## 3.4 Smaller things

- **Archived spaces** can be restored by an admin, from the list of spaces.
- **Your name** can be changed on the account screen. Not for a partner's people: the partner sets theirs.
- **Settings:** switches and choices save at once and say "Saved"; text has a Save button, and leaving with unsaved text asks.
- **Capture** takes pasted and dropped files, several at once.
- **Comments** start from selected text or the panel's button.
- **A page that is missing or not yours** says "This page isn't here, or you don't have access", with a way back.
- **Sign in** offers "Create an account" only when the server allows it.

## Order of work

1. Shared header, menu, dialog, message, dates and titles, then screens one group at a time. 2. States. 3. Ctrl+K.
4. Right panel. 5. The smaller things.

---

## Agents and partners

- Agents' tools, the partner API, source sync and capture keep their names, inputs and answers. `kinote_delete` still refuses a page with
  something inside: an agent must not empty a folder in one call.
- `kinote_move` now takes the contents along (1.1).
- Uploads by agents and sources are not asked about names. They keep today's rule for the same bytes in the same space,
  so a sync that repeats does not make copies.
- The changes feed reports each document that moved, went to Trash or came back.
- A partner's people get everything in Part 1 within their three spaces: contents, move, Trash, zip.

## Rules for the build

- Tests first. Each part adds browser tests of what people do, on a computer and at phone size. Leaks, review and restore are tested
  in the API with a viewer, an editor, an agent and a partner's person.
- `main` works after every pull request. Nothing depends on a setting to hide half-made screens.
- Database changes only add, and work while the previous version is still running.
- New libraries only where needed: accessible lists and menus, long lists, picture resizing on the server. Each is
  checked for licence and size.
- No picture or script from another site is ever loaded; the content security policy does not get looser.

## Left to the builder

Component and file layout, exact names of routes and fields, how the contents query pages, which library to use, icon
drawings, animation, the look within the existing theme, and exact wording that is not quoted here.

## Later, not now

PowerPoint slides and iPhone photos (HEIC) as pictures, carrying on a broken upload, starred items, pictures side by side,
filters in search, erasing from Trash.
