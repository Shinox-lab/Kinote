# Workspace export

Date: 18 Dec 2026. Brief: `docs/superpowers/briefs/2026-12-18-drive-and-workspace-export-import-brief.md`. This is the
first of three projects in that brief (export, then import, then Google Drive). Import and Drive get their own designs.

## Why

Customers ask "can I get my data out?" before they pay. Today only single files can be downloaded. A workspace admin
needs one action that gets the whole workspace out as a zip that other tools understand. The same format is what
Kinote's own importer (the next project) will read back, so the format is a contract, not a by-product.

## Goals

- A workspace admin exports the whole workspace as one zip, from workspace settings.
- The unzipped folder **opens as an Obsidian vault** with working links and properties.
- The zip **imports into Notion** (its Markdown & CSV importer) with the page tree, links between pages and
  collections kept.
- Every page, file, drawing, collection and comment thread the export covers is in the zip, and nothing is silently
  dropped: what can't be represented is listed in the manifest.
- Export works while the workspace is **read-only after a failed payment** (the billing design promises "read and
  export work").

## Non-goals

- **Confluence.** No Confluence-specific output, API push or documented route (owner's decision). Confluence import
  matters, but in the other direction: the import project must read Confluence's own space export.
- Per-space export, and export by non-admins (owner's decision: admins only, whole workspace). The older design's
  `POST /spaces/:id/export` for space admins is replaced by this.
- Version history, permissions that another tool can re-create, a scheduled Git push.
- Import of any kind (next project).

## Anti-goals

- **Leaking private content.** Other members' Inbox items must never be in an admin's export.
- **A zip that only Kinote can read.** If Obsidian or Notion need a conversion step, the export has failed its
  purpose, even if our importer reads it back fine.
- **Taking the service down.** A big workspace must not exhaust memory in the worker or block other jobs.

## Decisions

### Who and what (owner)

- Only a tenant `owner` or `admin` can start an export or download one.
- The export covers the whole workspace: every space that isn't archived, except Inbox spaces. Of the Inbox, the
  export holds, under a folder `My inbox/`, the items created by the exporting admin (`created_by_type = 'user'`), by
  agents the admin created (`agents.created_by`), and by connectors. Items created by any other member, or by another
  member's agent, are never included. Note that the app lets tenant admins open every Inbox item
  (`packages/core/src/permissions.ts`, `apps/api/src/routes/foundations.ts`), so "what the admin sees" is not the rule:
  the export is stricter on purpose, per the owner's "other members' private items stay out". Archived spaces,
  archived pages and archived files are left out.
- Pages are exported as their **live content** (what people see now), not the indexed version. The page's review status
  goes in its front matter.

### The flow (proposed, accepted with the playback)

1. In workspace settings, an admin clicks **Export workspace**. The API creates an export record and enqueues a job.
2. Settings shows the export's progress (pages and files done, out of the total) and the last few exports.
3. When it finishes, the admin who asked gets an email with a link back to settings, and settings shows **Download**.
4. The download lasts **7 days**. After that the zip is deleted and the record stays, marked expired.
5. If it fails, settings shows the failure and the admin can start another.

One export per workspace runs at a time. Starting a second while one is queued or running returns the running one.
The zip does **not** count toward the storage limit.

### The zip (proposed, accepted with the playback)

```
<workspace-slug>-export-2026-12-18/
  manifest.json
  README.md                      ← what this is, how to open it in Obsidian and Notion
  <Space name>/
    <Page title>.md
    <Page title>/                ← its sub-pages and the files under it
      <Sub-page>.md
      <file name>.pdf
    <Drawing page>.md            ← page holding a drawing block
    <Drawing page>/
      <drawing title>.excalidraw
      <drawing title>.svg
    <Collection title>.md        ← the collection page itself
    <Collection title>.csv       ← one row per row page: title, path, then one column per field
    <Collection title>/
      <Row page>.md
    comments.json                ← every thread in this space
  My inbox/
    ...
```

- **Paths.** One folder per space, then the document tree as folders: a page with children gets a folder of the same
  name beside its `.md`. Files go in the folder of the page they sit under, or the space folder at the top. Names are
  made safe for Windows, macOS and Linux (no `/ \ : * ? " < > |`, no trailing dot or space, no reserved names like
  `CON`, at most 120 characters). Titles that collide in one folder get ` (2)`, ` (3)` suffixes, in tree order. The
  manifest maps every id to its final path.
- **Page files.** Standard (CommonMark plus GFM tables and task lists) Markdown, with YAML front matter:
  ```yaml
  ---
  title: Laptop setup
  kinote_id: 5f0c…
  kinote_status: indexed          # or pending_review, never_indexed…
  created: 2026-03-02T10:14:00Z
  updated: 2026-11-30T08:01:00Z
  author: Dana Lee
  # collection rows only: one key per field, by field name
  Owner: Sam Ortiz
  Stage: Signed
  ---
  ```
  The Kinote-only keys carry a `kinote_` prefix so they don't collide with field names, which use their plain names
  (Obsidian shows them as properties). Values follow the field type: text and select as strings, multi-select as a
  list, number, checkbox as boolean, date as ISO date, person as the person's name, page as a relative link.
- **Links.** Every link to another exported page or file becomes a relative, URL-encoded Markdown link:
  `[Laptop setup](Onboarding/Laptop%20setup.md)`. This covers page-link inline content, file embeds, collection-view
  blocks and older `[[<document-id>]]` text. A link whose target isn't in the export (archived, someone else's Inbox,
  deleted) becomes its plain text and is listed in `manifest.json` under `unresolved_links`. Person and group mentions
  become `@Name` text.
- **Images and file embeds.** Images become `![alt](relative/path.png)`. Other files become a normal link to the file.
- **Drawings.** Each drawing block writes `<title>.excalidraw` (Excalidraw's JSON file format, from the live scene) and
  `<title>.svg`, and the page shows the SVG as an image, with a link to the `.excalidraw` file underneath.
  *My call on rendering:* the only SVG renderer today is Excalidraw's `exportToSvg` in the browser
  (`apps/web/src/components/drawing/DrawingPreview.tsx`). The worker runs it under jsdom, with the fonts embedded. The
  first plan task is a spike that proves this works on the demo seed's drawings. The SVG has to be recognisably the
  drawing (shapes, text, arrows, in light mode); pixel parity with the app isn't required. If the spike fails, ship
  only the `.excalidraw` file plus a link to it (Obsidian's Excalidraw plugin opens it), add a `warnings` entry, and
  tell the owner before building further. No headless Chromium in the worker image.
- **Callouts** become `> [!note]` blockquotes (readable everywhere, and native in Obsidian).
- **Collections.** The collection page is a normal page. Its rows are its child pages (each with its field values in
  front matter), plus a `.csv` beside the collection page: columns `Title`, `Path`, then one per field in field order,
  values as text (multi-select joined with `, `, person by name, page as the title). Views (table, board, calendar,
  timeline) aren't exported. The manifest records each collection's fields with their types and options, so our own
  importer can rebuild them exactly.
- **Files.** Their current published version, byte for byte, under their file name. A file with no published version
  (still extracting, awaiting review) goes out as its latest version and the manifest says so.
- **Comments.** `comments.json` per space: threads with the page id and path, the anchor text where known, and each
  comment's author name, time, text and resolved state. Not shown by any tool. It's there so nothing is lost and our
  importer can use it.
- **`manifest.json`.** Format version (`"kinote_export": 1`), the export time, the workspace name, and who exported it.
  Then: spaces (id, name, folder), every document (id, kind, title, path, parent id, status, created and updated, and
  for files the mime type and size), collections with their fields, members (name, email, role; informational only),
  `unresolved_links`, and `warnings` (anything left out or changed, per document). The manifest is the format our
  importer reads.
- **README.md** at the top: one paragraph on what it is, then "Open in Obsidian" (open this folder as a vault) and
  "Import into Notion" (Settings → Import → Markdown & CSV, choose the zip).

### Built as (my pick, from the approaches below)

A worker job that streams the zip into object storage, then emails the requester.

## Approaches considered

- **A. Worker job, streamed zip into object storage, emailed link.** *Picked.* It reuses the `jobs` queue and
  `ObjectStorage` (which already has `getStream`), and memory stays flat because the zip is written as a stream. It
  survives a closed tab, can show progress, and matches the brief's progress, expiry and email requirements.
- **B. Stream the zip straight from an API request.** No job and no stored zip. It fails on big workspaces (proxy
  timeouts), has no progress or email, and a dropped connection starts over.
- **C. One job per space, then stitch the parts.** More parallel, but it adds stitching and partial-failure cases to a
  job that isn't urgent.

## How it fits the code today

- **Live content means saved live state.** The job reads `pages.ydoc_state` as stored. Edits the collab server hasn't
  saved yet (seconds' worth) are missed. That's accepted, and the job doesn't flush collab for each page *(my call)*.
- **Jobs.** The worker loop runs tenants and their jobs one after another, and a job's lease is 300 s
  (`apps/worker/src/runner.ts`). An export that ran inside a job would hold up every other workspace's indexing for
  minutes and be reclaimed mid-run. So *(my call)* the build runs **beside** the job loop, in the same worker process:
  an `export.build` job is a watchdog. When no build of that export is alive (no heartbeat on the export record in the
  last 90 s), it starts one in the background and requeues itself to check again in 60 s. When the export is `ready`
  or `failed`, it completes. A worker process runs at most one build at a time. A crashed build is restarted from
  scratch by the next watchdog run, up to 3 attempts, then the export is `failed`. The build writes progress and a
  heartbeat to the export record.
- **A record of exports.** A new `exports` table: `id`, `tenant_id`, `requested_by`, `status` (`queued`, `running`,
  `ready`, `failed`, `expired`), progress counts, `object_key`, `size_bytes`, `error`, `created_at`, `finished_at`,
  `expires_at`. When an export becomes `ready`, an `export.expire` job is enqueued with `run_at = expires_at`. It deletes the zip and
  marks the record `expired` *(my call: it uses the existing queue, and no cross-workspace sweep is needed)*. Reads
  treat a past `expires_at` as expired even if that job hasn't run yet.
- **Routes.** `POST /api/v1/exports` (admin; starts one, or returns the one running), `GET /api/v1/exports` (the recent
  ones), and `GET /api/v1/exports/:id/download` (admin; streams the zip from storage, or redirects to a signed URL if
  the storage driver offers one). The POST is marked `whenSuspended: 'allow'` (`apps/api/src/usageLimits.ts`), because
  a suspended workspace must still be able to export. Each export start and download writes an audit event.
- **Live content.** For each page, the job reads the live `ydoc_state`, turns it into blocks the same way the snapshot
  does (`packages/core/src/snapshot.ts`), and renders Markdown with the server editor. The export doesn't use the stored
  `versions.markdown` as it is: it needs live content, and the stored Markdown links to `/p/<id>`. Rewriting links
  works on the blocks before rendering (a page-link node's `documentId` → its relative path), so no regex on Markdown
  text is needed except for the old `[[<id>]]` form.
- **Custom blocks.** The editor's external HTML for page links, file embeds and collection views emits `/p/<id>` hrefs
  (`packages/shared/src/editorSchema.ts`). The export needs its own conversion of these blocks (and of drawings and
  callouts) before Markdown rendering, so the output is the format above, not the in-app paths.
- **Field values.** `page_field_values` holds the live values. Names for person and page values come from the
  existing resolver (`packages/core/src/collections/fields.ts`).
- **Email.** The worker sends "Your export is ready" itself, with a link to settings, not to the file, so a forwarded
  email is useless without signing in. The `Mailer` lives only in `apps/api/src/mail.ts` today. Move it (and
  `createSmtpMailer`) to a package both apps import. The worker already gets `SMTP_URL`, `MAIL_FROM` and `PUBLIC_URL`
  (it shares the API's environment block in `docker-compose.yml`), so deployment doesn't change. The email is best
  effort: no SMTP configured, or a send failure, is logged, and the export still ends `ready` *(my call)*.
- **Tenant isolation.** The job runs inside `withTenantTx` for its tenant. Object keys go through `assertTenantKey`.

## Tests that must pass before it ships

- A seeded workspace (the demo seed covers pages, sub-pages, collections with every field type, files and drawings)
  exports. Then automated checks verify every page and file is in the zip, every internal link resolves to a file in
  the zip, the front matter parses as YAML, and the manifest matches.
- Other members' Inbox items are never in the zip; the exporting admin's own are.
- Archived pages are absent and links to them are plain text and listed.
- A suspended workspace can export.
- A non-admin gets 403 on all three routes.
- File names that are illegal on Windows, and duplicate titles, produce safe, unique paths.
- Memory stays bounded on a large synthetic workspace (thousands of pages, a few GB of files).
- **By hand, before launch, recorded in the PR:** open the unzipped export as an Obsidian vault (links, properties, the
  drawing SVGs show). Import the zip into a real Notion workspace and check the tree, links between pages and whether
  collections arrive as databases. Whatever Notion does badly gets written into the README, or fixed in the format if
  it's cheap.

## Left to the builder

- The zip library (it must stream). How often progress is written. The exact sweep schedule.
- The settings UI layout, within the flow above.
- The exact manifest JSON schema (put it in `packages/contracts` with Zod, since the importer will parse it).
- Whether downloads stream through the API or redirect to a signed URL, per storage driver.
- How the job avoids being reclaimed mid-run (heartbeat or a longer lease for this queue).
