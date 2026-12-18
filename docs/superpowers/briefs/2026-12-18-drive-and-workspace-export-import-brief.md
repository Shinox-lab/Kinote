# Brief: Google Drive connector, and whole-workspace export and import

Date: 18 Dec 2026. A hand-off for a new session: what the owner asked for, what exists in the code today, what the
earlier designs already decided, and the questions to settle before designing. This is not a design; start the new
session by brainstorming from it.

## Status (updated 18 Dec 2026, end of session)

- **Export: done.** Shipped in PR #34 (merged). Spec `docs/superpowers/specs/2026-12-18-workspace-export-design.md`,
  plan `docs/superpowers/plans/2026-12-18-workspace-export.md`. Still open from it, for the owner by hand: open an
  export as an Obsidian vault, import one into Notion (check the README's menu names), rebuild the worker image (it now
  needs `jsdom` and `@excalidraw/utils`). Deferred review findings are listed in PR #34's description.
- **Import: next.** Not started. Decided already:
  - Export does nothing for Confluence, but import **must read Confluence's own space-export format**.
  - Import also reads Notion's and Obsidian's exports, and Kinote's own zip (its `manifest.json`,
    `kinote_export: 1`, schema `ExportManifestSchema` in `packages/contracts/src/export.ts`) for a round trip.
  - Start with superpowers:brainstorming from this brief's "Import" section and the open questions below.
- **Google Drive connector: after import.** Not started; see "Google Drive: what to settle first".

## What the owner asked for

- **Google Drive**, as a connector of the hosted product (it was listed as a feature for the landing page, but is not
  built).
- **Export and import of a whole workspace**, which "must work with the others", named as Notion, Obsidian and
  Confluence. Today only single files can be downloaded.

The landing page (separate work) will not claim either feature until it ships.

These are **two independent projects**. Design and build them one at a time. Suggested order: export first (it's the
smallest, it's what customers ask about before paying, it answers "can I get my data out", and its file format is what
import reads back), then import, then Drive.

## What exists today (checked 18 Dec 2026)

- **Content model.**
  - A workspace (tenant) has spaces. Each space holds a tree of documents of kind `page` or `file`.
  - Pages are BlockNote blocks stored as Yjs (`ydoc_state`). Each version keeps a Markdown rendering made by
    `blocksToMarkdownLossy` (`packages/core/src/snapshot.ts`).
  - Collections (fields, values; table, board, calendar and timeline views), Excalidraw drawings (a block type),
    comments (threads), versions with review status, and members with roles and space grants.
- **Links.**
  - Page links are link nodes in blocks, plus older `[[<document-id>]]` text, recorded in the `links` table by document
    id.
  - An export has to turn ids into relative paths; an import has to turn paths or titles back into ids.
- **Writing pages.**
  - `POST /api/v1/pages` takes Markdown, and files go through the upload routes.
  - The demo seed (`packages/core/src/demo/seed.ts`) builds a whole workspace through these routes, including
    collections, field values and files, which makes it a working example of an importer.
- **Sources.**
  - The `sources` table supports only `upload_api`: a token-scoped `PUT` / `DELETE` by `external_id`, with
    `source_items`.
  - A connector's version needs review unless its source is `trusted`.
  - Spec: `docs/superpowers/specs/2026-10-20-slice-2b-sources-and-console-design.md`.
- **The main design already planned both** (`docs/kinote-standalone-design.md`):
  - **Connector interface:** `listChanges(ctx, cursor)`, `listAll(ctx)` and `fetch(ctx, ref)`, all feeding
    `submitVersion` as `created_by_type = 'connector'`.
  - **Drive** (section "Google Drive"):
    - OAuth per workspace, and each mapping pairs a folder with a space.
    - Changes come from the Drive changes feed with a page token, and a daily reconcile lists the mapped folders.
    - Google Docs export as DOCX and Sheets as XLSX, then go through extraction like any upload.
    - Subfolders are flattened in v1.
    - Its delivery test: "a file trashed in Drive is withdrawn and its citing page flagged."
  - **Export** (section "Export"):
    - A space admin exports a space as a zip.
    - The zip holds one Markdown file per page, with YAML front matter (`id`, `title`, `version`, `status`, `sources`),
      the tree as folders, the original files and a `manifest.json`.
    - Indexed versions by default, and live content on request.
    - Its test: "an export zip opens in a Markdown editor."
  - **Import:** Markdown and Obsidian import were out of scope for v1. Now the owner wants it.
  - **Not built:** the `secrets` and `source_mappings` tables, cursors, reconcile and the export job.
- **Plan limits now apply** (the console pushes them):
  - Free has 3 seats, 1 GB of storage and 100 AI credits a month.
  - Indexing is unlimited for now (an open decision).
  - An import or a Drive sync must respect the storage limit and fail clearly when it runs out.

## Export: what "works with the others" means

A proposal for the design session to confirm:

- **One format that opens everywhere.** A zip with:
  - one folder per space, and sub-pages as sub-folders;
  - one `.md` file per page, using standard Markdown and **relative links** (`[Title](../Other%20page.md)`);
  - YAML front matter for title, id, dates, author and collection field values;
  - files beside the page that holds them, or in an `attachments/` folder;
  - collections as a folder of row pages plus a `.csv` of their fields;
  - drawings as `.excalidraw` (JSON), plus an SVG or PNG so other tools can show them;
  - a `manifest.json` describing it all.
- **What that zip means in each tool:**
  - **Obsidian:** open the unzipped folder as a vault. Relative Markdown links and front matter (Obsidian's
    "properties") work as they are.
  - **Notion:** its Markdown/ZIP importer reads the `.md` files and keeps the folder tree. Check whether links between
    imported pages survive and how CSV becomes a database. This needs a real round-trip test, not an assumption.
  - **Confluence:** it has no plain-Markdown space importer. Options:
    - Confluence's own importers. Check what Confluence Cloud offers today (for example its Notion importer).
    - Push pages through the Confluence REST API in storage format.
    - Document a manual route.
    Decide this in the design session.
- **Scope question:** a whole workspace (every space the person can see, or everything for an admin) versus one space.
  The owner said a whole workspace.
- **What's left out, by default:**
  - version history (current or indexed version only);
  - comments (maybe as a `comments.json`?);
  - members and permissions (a list in the manifest, but they can't be re-created elsewhere).
- **Runs as a worker job.** Large workspaces take time. Give it progress, a download link that expires, and an email
  when it's ready (the emails work is in Kinote-SaaS's billing launch design).
- **Export must work when the workspace is read-only** (failed payment): the billing doc promises "read and export
  work".

## Import: what "works with the others" means

Each source has its own format. Plan one importer per format, all writing through the same internal path as the demo
seed.

- **Notion** ("Export → Markdown & CSV" zip):
  - Pages are `Title <32-hex-id>.md` and sub-pages are in a folder of the same name.
  - Databases come as a `.csv` (sometimes `_all.csv`) plus a folder of row pages.
  - Links are URL-encoded relative paths that contain the ids.
  - Large exports arrive as several part zips, or zips inside zips.
  - The alternative is the Notion API (OAuth), which is richer (properties, comments) but more work.
  - Mapping: databases → collections, with property types → field types.
- **Obsidian vault** (a folder or zip):
  - `[[Wikilinks]]`, including `[[Page|alias]]`, `[[Page#Heading]]` and shortest-path names.
  - `![[embeds]]` and attachments.
  - Front matter properties and `#tags`.
  - Callouts (`> [!note]`).
  - The `.obsidian/` folder is ignored.
  - Plugin formats need a decision (`.canvas`, Excalidraw's `.excalidraw.md`).
- **Confluence** (Cloud space export, "HTML" or "XML"):
  - The HTML export has one page per file plus `attachments/`. Its storage-format macros (`ac:` elements) need mapping
    or dropping.
  - The XML export is a full backup and much harder.
  - The REST API is the other route.
- **Kinote's own export:** a full round trip. Export then import gives back the same pages, links, collections and
  files. This is the best regression test for both features.

**Rules every importer needs, as design questions:**
- **Review.** Do imported pages skip review? They're the admin's own action, which suggests trusted. Or do they land
  "awaiting approval" in review spaces?
- **Authorship.** Imported pages are authored by the person importing, with the original author and date kept in front
  matter or metadata.
- **Links.** Links are resolved after all pages exist. Unresolved ones stay as text and are reported.
- **The import report.** What was imported, skipped and unsupported, per file.
- **Target.** A new space, or into an existing one. What happens on a title clash?
- **Re-importing the same export.** Does it duplicate pages or update them? Notion's ids make updating possible.
- **No AI routing:** pages are placed as the tree says. Indexing still runs, which matters for the indexing-limits
  decision.

**Security:**
- **Zips:** guard against zip bombs and path traversal, and cap file count and size.
- **Confluence HTML:** goes only through the existing sanitiser.
- **Files:** never execute an imported file.

## Google Drive: what to settle first

- **Google's OAuth verification decides the shape.**
  - Reading a user's whole Drive (`drive.readonly`) is a *restricted* scope. A public app needs Google's verification
    *and a yearly third-party security assessment*: slow and costly.
  - `drive.file` with the Google Picker (the user picks files or folders) avoids that, but only reaches what was picked.
    Check whether picking a folder grants its contents for the changes feed.
  - Self-hosters can use their own OAuth client (an "internal" app in their Google Workspace needs no verification).
  - Decide this before anything else. It may turn "sync a folder" into "pick files to keep in step".
- **Sync or import?**
  - One-way sync (Drive stays the master, and files in Kinote are read-only copies that update) is what the earlier
    design planned.
  - A one-off "import from Drive" is much smaller.
  - Two-way sync is out of scope.
- **Google Docs: files or pages?** The earlier design treats a Google Doc as a DOCX file (previewed and searchable, not
  editable). Some customers will expect a Doc to become an editable page, which is an importer rather than a sync.
- **Mapping:** a folder → a space (as designed), or a folder → a place in a space's tree? The earlier design flattened
  subfolders in v1.
- **Deletes:**
  - A file trashed in Drive is withdrawn in Kinote, and pages citing it are flagged (as designed).
  - When the connection is lost (token revoked), the source goes to `error`, files stay, and an admin is told.
- **Secrets:** refresh tokens need the planned `secrets` table, encrypted with a key from the environment, never logged.
- **Limits:** synced files count toward storage. What happens when a sync would exceed the plan?

## Questions for the owner (start the design session with these)

1. Export: whole workspace only, or per space too? Who may export: admins only, or anyone for what they can see?
2. Import: which source matters most for the first release? Notion, Obsidian or Confluence: they are three separate
   importers.
3. Confluence: is Cloud enough, or are there Server/Data Center customers?
4. Drive: one-off import, or a sync that stays in step? Google Docs as files or as editable pages?
5. Drive on the hosted service: accept Google's verification and security assessment, or start with file picking
   (`drive.file`)?
6. Imported pages in review spaces: published straight away, or waiting for approval?

## Where to look

- `docs/kinote-standalone-design.md`: sections "Connectors", "Google Drive", "Export", "Out of scope for v1".
- `docs/superpowers/specs/2026-10-20-slice-2b-sources-and-console-design.md`: sources, tokens, the trusted switch.
- `packages/core/src/demo/seed.ts`: a whole workspace built through the API (a model for importers).
- `packages/core/src/snapshot.ts`: blocks → Markdown, and link extraction.
- `packages/db/src/schema/`: `documents`, `versions`, `links`, `collections`, `sources`.
- Kinote-SaaS `docs/superpowers/specs/2026-12-17-billing-launch-design.md`: plan limits and the email system.
