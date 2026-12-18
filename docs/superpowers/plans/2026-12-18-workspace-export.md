# Workspace Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tenant admin exports the whole workspace as a zip that opens as an Obsidian vault and imports into Notion.

**Architecture:** A pure export core in `packages/core/src/export/` (paths, page Markdown, CSV, collection of the
workspace, a streaming zip builder) is driven by a watchdog job in the worker that runs the build beside the job loop,
writes the zip to object storage, and emails the admin. The API has three admin routes, and the web console has an
Export section in workspace settings.

**Tech Stack:** TypeScript, Fastify, Drizzle and Postgres (RLS), BlockNote server editor, Yjs, vitest. New
dependencies: `yazl` (streaming zip) and `yaml` in core; `jsdom` and `@excalidraw/excalidraw@0.18.1` in the worker;
`yauzl` as a test dependency at the root.

**Spec:** `docs/superpowers/specs/2026-12-18-workspace-export-design.md`

## Global Constraints

- Only tenant `owner`/`admin` can start, list or download exports (`requireTenantAdmin`, `apps/api/src/routes/admin.ts`).
- Whole workspace: non-archived spaces, non-archived documents. Inbox goes under `My inbox/` and holds only items
  created by the admin (`user`), by agents whose `agents.created_by` is the admin, or by connectors.
- Pages export their **live** content (`pages.ydoc_state` as stored), with `kinote_status` in the front matter.
- Download link lasts **7 days**. The zip does **not** count toward storage.
- One export per workspace queued or running at a time. Starting another returns the existing one.
- Export works while the workspace is suspended: the POST route is marked `whenSuspended: 'allow'`.
- File names: no `/ \ : * ? " < > |` or control characters, no trailing dot or space, no Windows reserved names
  (`CON PRN AUX NUL COM1–9 LPT1–9`, any case, with or without an extension), at most **120** characters before the
  extension. Collisions in a folder get ` (2)`, ` (3)` in tree order.
- Front matter: Kinote keys prefixed `kinote_` (`kinote_id`, `kinote_status`), plus `title`, `created`, `updated`,
  `author`, and collection field values under their plain field names.
- Links to exported targets are relative and URL-encoded per path segment (`encodeURIComponent`). Unexported targets
  become plain text and are listed in `manifest.unresolved_links`.
- Manifest top-level key `"kinote_export": 1`.
- Every new table: `tenant_id`, RLS enabled and forced, `tenant_isolation_policy` (as in
  `packages/db/migrations/0049_mcp_uploads.sql`).
- Build runs beside the job loop: at most one per worker process. Heartbeat every **30 s**. A build is dead after
  **90 s** without a heartbeat. The watchdog rechecks every **60 s**. At most **3** build attempts.

## Review Focus

1. **A page linking to itself, to its parent, or across spaces**: the link resolves to a correct relative path
   (`../`, `../../Other space/…`). Test in Task 3.
2. **A title that is empty, only illegal characters, or only emoji**: it becomes `Untitled` and not an empty name or a
   name that is only spaces. Test in Task 3.
3. **A file whose stored object is missing in storage**: the export still finishes, the file is left out, and
   `warnings` names it. Test in Task 6.
4. **Two admins clicking Export at the same moment**: exactly one export record and one job. Test in Task 8.
5. **A worker restart mid-build**: the next watchdog restarts it, and a stale build that wakes up can't overwrite a
   newer attempt's result (it checks its attempt number before writing `ready`). Test in Task 7.

---

### Task 1: Spike: render a drawing to SVG in the worker

The spec's fallback depends on this, so it goes first.

**Files:**
- Create: `apps/worker/src/export/drawingSvg.ts`
- Test: `apps/worker/test/drawingSvg.test.ts`
- Modify: `apps/worker/package.json` (add `jsdom`, `@excalidraw/excalidraw@0.18.1`, `react`, `react-dom` at the web
  app's versions)

**Interfaces:**
- Produces: `renderDrawingSvg(elements: DrawingElement[]): Promise<string | null>`. It returns SVG markup, or null
  when rendering throws (the caller then writes only the `.excalidraw` file and a warning). `DrawingElement` comes
  from `@kinote/contracts`.

- [ ] **Step 1: Write the failing test**: `renders a rectangle and a text element`. Expect the result to start with
  `<svg`, contain `<rect` or `<path`, and contain the text `Hello`. `returns null for garbage`: pass
  `[{ id: 'x' } as any]` and expect `null`, with no throw.
- [ ] **Step 2: Run** `pnpm vitest run apps/worker/test/drawingSvg.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement.** Create one jsdom window per process, lazily, and set `window`, `document`, `navigator`,
  `DOMParser`, `devicePixelRatio`, `FontFace` (stub) and `fonts` (stub) on `globalThis` before a dynamic `import` of
  `@excalidraw/excalidraw`. Call `exportToSvg({ elements, appState: { exportBackground: true, viewBackgroundColor: '#ffffff' }, files: null, exportPadding: 10 })`
  and return `svg.outerHTML`. Mirror any environment setup `apps/web/src/components/drawing/excalidrawEnv.js` does.
  Wrap everything in try/catch and return `null` on failure.
- [ ] **Step 4: Run the test.** Expected: PASS. **If it can't be made to pass in about two hours, stop.** Make
  `renderDrawingSvg` always return `null`, keep the garbage test, delete the rectangle test, and tell the owner that
  drawings will ship as `.excalidraw` only (spec fallback) before going on.
- [ ] **Step 5: Commit** `feat(worker): render drawings to SVG for export`.

### Task 2: Contracts, the exports table, and the mailer move

**Files:**
- Create: `packages/contracts/src/export.ts` (export it from `packages/contracts/src/index.ts`)
- Create: `packages/db/src/schema/exports.ts` (export it from the schema index)
- Create: `packages/db/migrations/0057_exports.sql`. Add a journal entry `idx: 57`, `tag: "0057_exports"` to
  `packages/db/migrations/meta/_journal.json`.
- Move: `apps/api/src/mail.ts` → `packages/shared/src/mail.ts` (re-export it from `@kinote/shared`; update the API
  imports; move `nodemailer` and its types to `packages/shared/package.json`)
- Modify: `packages/contracts/src/index.ts`: add `'export.started'` and `'export.downloaded'` to
  `AuditEventTypeSchema`
- Test: `apps/api/test/contracts.test.ts` (extend it)

**Interfaces:**
- Produces (contracts):
  - `EXPORT_FORMAT_VERSION = 1`, `EXPORT_TTL_DAYS = 7`
  - `ExportStatusSchema = z.enum(['queued','running','ready','failed','expired'])`
  - `ExportSchema`, the API's view of one export: `{ id, status, requested_by: {id,name}, progress: {done,total}, size_bytes: number|null, error: string|null, created_at, finished_at: string|null, expires_at: string|null }`
  - `ExportListSchema = z.object({ exports: z.array(ExportSchema) })`
  - `ExportManifestSchema`: `{ kinote_export: z.literal(1), exported_at, workspace: {id,name,slug}, exported_by: {id,name}, spaces: [{id,name,folder,kind}], documents: [{id,kind:'page'|'file',space_id,parent_id:nullable,title,path,status,created,updated, mime_type?, size_bytes?, collection?: true}], collections: [{id, fields: [{id,name,type,options}]}], members: [{name,email,role}], unresolved_links: [{from_id, target_id, text}], warnings: [{document_id: nullable, message}] }`
  - The types `ExportManifest` and `ExportView` (`z.infer`).
- Produces (db): an `exports` table with `id uuid pk`, `tenant_id`, `requested_by uuid → users`, `status text`
  (CHECK in the 5 values), `attempts int default 0`, `heartbeat_at timestamptz`, `progress_done int default 0`,
  `progress_total int default 0`, `object_key text`, `size_bytes bigint`, `error text`, `created_at`, `finished_at`,
  `expires_at`. It has a partial unique index `exports_one_active_idx ON (tenant_id) WHERE status IN ('queued','running')`.
  Drizzle export: `exports`.
- Produces (shared): `Mailer`, `Mail`, `trySend`, `createSmtpMailer`, `MemoryMailer`, unchanged in shape.

- [ ] **Step 1: Write failing tests**: `ExportManifestSchema parses a minimal manifest` (one space, one page) and
  `rejects kinote_export: 2`.
- [ ] **Step 2: Run** `pnpm vitest run apps/api/test/contracts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the contracts, the schema file, and the migration (hand-written, RLS as in 0049, with a
  header comment saying what the table is for). Move the mailer.
- [ ] **Step 4: Run** `pnpm db:migrate` against the dev DB, then `pnpm typecheck && pnpm vitest run apps/api/test/contracts.test.ts apps/api/test/emailAccounts.test.ts apps/api/test/demoSeedMail.test.ts`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat: exports table, export contracts; mailer moves to shared`.

### Task 3: Paths and relative links

**Files:**
- Create: `packages/core/src/export/paths.ts`
- Test: `packages/core/test/export.paths.test.ts`

**Interfaces:**
- Produces:
  - `safeName(title: string): string`. Strips illegal and control characters, trims trailing dots and spaces,
    prefixes reserved names with `_`, cuts to 120 characters, and turns an empty result into `Untitled`.
  - `class PathAllocator { claim(folder: string, base: string, ext: string): string }`. Returns
    `folder/base.ext`, or `folder/base (2).ext` and so on. Comparison ignores case, because of macOS and Windows.
    Claiming `X.md` and then the folder `X` for its children is not a collision (the folder is `X/`).
  - `relativeLink(fromFile: string, toFile: string): string`. A POSIX relative path from `fromFile`'s folder, with
    each segment run through `encodeURIComponent`.

- [ ] **Step 1: Write failing tests**:
  - `safeName('a/b:c?')` → `'a b c'` (each illegal character becomes a space, runs collapse).
  - `safeName('CON')` → `'_CON'`, `safeName('con.txt')` → `'_con.txt'`.
  - `safeName('dots...')` → `'dots'`.
  - `safeName('   ')` → `'Untitled'`, `safeName('🙂')` → `'🙂'`.
  - `safeName('x'.repeat(300)).length` → `120`.
  - The allocator gives `Notes.md`, `Notes (2).md`, `notes (3).md` for `Notes`, `Notes`, `notes` in one folder.
  - `relativeLink('Eng/Onboarding.md', 'Eng/Onboarding/Laptop setup.md')` → `'Onboarding/Laptop%20setup.md'`.
  - `relativeLink('Eng/A/B.md', 'Sales/C.md')` → `'../../Sales/C.md'`.
  - `relativeLink('Eng/A.md', 'Eng/A.md')` → `'A.md'`.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/export.paths.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): export paths`.

### Task 4: Page to Markdown, front matter, and the collection CSV

**Files:**
- Create: `packages/core/src/export/pageMarkdown.ts`
- Create: `packages/core/src/export/csv.ts`
- Modify: `packages/core/package.json` (add `yaml`)
- Test: `packages/core/test/export.pageMarkdown.test.ts`, `packages/core/test/export.csv.test.ts`

**Interfaces:**
- Consumes: `relativeLink` (Task 3).
- Produces:
  - `interface LinkContext { fromPath: string; pathOf(documentId: string): string | undefined; userName(id: string): string; groupName(id: string): string; drawingPath(drawingId: string, ext: 'svg' | 'excalidraw'): string; hasSvg(drawingId: string): boolean }`
  - `pageToMarkdown(blocks: BlockLike[], ctx: LinkContext): Promise<{ body: string; unresolved: Array<{ targetId: string; text: string }> }>`
  - `frontMatter(fields: Record<string, unknown>): string`. YAML between `---` lines, keys in insertion order.
  - `fieldValueForExport(field: FieldDef, raw: unknown, names: { user(id): string; pagePath(id): string | undefined; pageTitle(id): string }, fromPath: string): unknown`.
    Per type: `text` and `select` → string; `multi_select` → string[]; `number`; `checkbox` → boolean; `date` →
    `YYYY-MM-DD`; `person` → name; `page` → a relative link `[Title](path)`, or the title when the page isn't
    exported. The select and multi_select ids resolve to choice labels from `field.options.choices`.
  - `collectionCsv(fields: FieldDef[], rows: Array<{ title: string; path: string; values: Record<string, unknown> }>): string`.
    RFC 4180, CRLF, a header row `Title,Path,<field names…>`, multi_select joined with `, `, booleans as
    `true`/`false`.

The approach for `pageToMarkdown`: map the Kinote blocks to plain BlockNote blocks, then call
`createServerEditor().blocksToMarkdownLossy`. Never post-process the Markdown, except for the old `[[uuid]]` text,
which is rewritten in text nodes before rendering.

| Kinote node (see `packages/shared/src/editorSchema.ts`) | Becomes |
|---|---|
| page-link inline (`documentId`) | `link` with `href: relativeLink(...)`, or plain text when `pathOf` is undefined (recorded in `unresolved`) |
| mention / group mention | text `@Name` |
| `fileEmbed` block | `image` block with a relative `url` when the target is an image mime; otherwise a paragraph with one link |
| `collectionView` block | a paragraph with a link to the collection's `.md` |
| `drawing` block | if `hasSvg`: an image of `drawingPath(id,'svg')`, then a paragraph linking `drawingPath(id,'excalidraw')`; otherwise only that paragraph |
| `callout` block | a paragraph whose text starts `[!note] `, wrapped in a quote block (check what BlockNote emits, and adjust until the output is `> [!note] …`) |
| `[[uuid]]` in text | the same as a page-link inline |

- [ ] **Step 1: Write failing tests**, with blocks built as plain objects like `packages/core/test/snapshot.drawings.test.ts` does:
  - `page link becomes a relative link`: body contains `[Laptop setup](Onboarding/Laptop%20setup.md)`.
  - `link to an unexported page becomes its text and is reported`: body contains `Secret plan`, no `](`, and
    `unresolved` has one entry with that target id.
  - `old [[id]] text resolves`.
  - `mention becomes @Name`.
  - `image file embed becomes an image`: body contains `![`.
  - `drawing with svg shows image and links the .excalidraw`.
  - `drawing without svg only links the .excalidraw`.
  - `callout becomes an Obsidian callout`: body contains `> [!note]`.
  - `frontMatter round-trips through yaml.parse`, including a title with `: ` and a leading `#`.
  - `fieldValueForExport` gives one expected value per field type (8 cases).
  - `collectionCsv quotes commas, quotes and newlines`.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/export.pageMarkdown.test.ts packages/core/test/export.csv.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): export pages as Markdown with relative links`.

### Task 5: Collect the workspace (what goes in, and where)

**Files:**
- Create: `packages/core/src/export/collect.ts`
- Test: `packages/core/test/export.collect.test.ts` (uses `buildTestApp`, `bootstrapTenant`, `useTestDb`,
  `signUpMember` and `createAgent` from `apps/api/test/support/testkit.ts`)

**Interfaces:**
- Consumes: `safeName` and `PathAllocator` (Task 3).
- Produces:
  - `inboxItemIncluded(doc: { createdByType: string; createdBy: string }, adminUserId: string, adminAgentIds: ReadonlySet<string>): boolean`
  - `interface ExportDoc { id; kind: 'page'|'file'; spaceId; parentId: string|null; title; path: string; folder: string; isCollection: boolean; createdAt: Date; updatedAt: Date; authorName: string; status: string; file?: { objectKey: string; fileName: string; mimeType: string; sizeBytes: number; fromLatest: boolean } }`
    `path` is the `.md` file for a page, or the file's own path for a file. `folder` is where its children go.
  - `interface ExportPlan { workspace: {id,name,slug}; admin: {id,name}; spaces: Array<{id,name,folder,kind}>; docs: ExportDoc[]; collections: Map<string, FieldDef[]>; members: Array<{name,email,role}>; userNames: Map<string,string>; groupNames: Map<string,string> }`
  - `collectWorkspace(tenantId: string, adminUserId: string): Promise<ExportPlan>`. It reads metadata only, never
    `ydoc_state` or file bytes, in one `withTenantTx`.

Rules:
- Spaces are in name order, with the Inbox last as `My inbox`. Space folder names go through the `PathAllocator` at
  the root.
- Documents are walked depth-first in `(position, title, id)` order (the tree's order,
  `apps/api/src/routes/foundations.ts`).
- Archived documents are skipped, and so is their whole subtree. A document whose parent isn't exported is skipped too.
- Status: for a page, the latest version's status, or `never_indexed` with no version. For a file, the published
  version's status (or the latest's, with `fromLatest: true`).
- Updated: the page's `live_updated_at`, or the file version's `created_at`.

- [ ] **Step 1: Write failing tests**:
  - `inboxItemIncluded`: the admin's own → true; another user → false; the admin's agent → true; another member's
    agent → false; a connector → true.
  - `collects tree as folders`: a space `Eng` with `Onboarding` → `Laptop setup` gives the paths
    `Eng/Onboarding.md` and `Eng/Onboarding/Laptop setup.md`.
  - `skips archived pages and their children`.
  - `skips archived spaces`.
  - `Inbox holds only the admin's items`: a member files an Inbox page, the admin files one, and only the admin's
    appears, under `My inbox/`.
  - `marks collections and their fields`.
  - `file under a page sits in the page's folder`.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/export.collect.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): collect a workspace for export`.

### Task 6: Build the zip

**Files:**
- Create: `packages/core/src/export/buildExport.ts`, `packages/core/src/export/readme.ts`
- Modify: `packages/core/package.json` (add `yazl`, `@types/yazl`), and `packages/core/src/index.ts` (export
  `buildExport`, `collectWorkspace`, `inboxItemIncluded`)
- Modify: root `package.json` (add `yauzl`, `@types/yauzl` as dev dependencies, for tests)
- Test: `packages/core/test/export.build.test.ts`

**Interfaces:**
- Consumes: Tasks 3–5. `ObjectStorage` from `@kinote/shared`. `editor.yDocToBlocks`, `withDrawingText` and
  `versionDrawings` as `packages/core/src/snapshot.ts` uses them.
- Produces:
  - `buildExport(o: { tenantId: string; exportId: string; adminUserId: string; storage: ObjectStorage; renderDrawingSvg: (els: DrawingElement[]) => Promise<string | null>; onProgress: (done: number, total: number) => Promise<void>; now: Date }): Promise<{ objectKey: string; sizeBytes: number; manifest: ExportManifest }>`
  - The zip root folder is `<workspace-slug>-export-<YYYY-MM-DD>/`. The object path is `exports/<exportId>.zip`,
    stored with mime `application/zip`.

Order and streaming:
- `collectWorkspace`, then pipe a `yazl.ZipFile` `outputStream` into `storage.put(...)`, which is started first and
  awaited last.
- Each page is read in its own short `withTenantTx` (`ydoc_state` + `page_field_values`). Its Markdown is
  `frontMatter + body`.
- For each drawing in the page: write `.excalidraw` (`{ type: 'excalidraw', version: 2, source: 'kinote', elements, appState: {}, files: {} }`),
  and `.svg` when `renderDrawingSvg` returns markup. Drawings go in the page's folder, named by
  `safeName(drawing title)` through the same allocator.
- Each file's bytes come from `storage.getStream`, added with `addReadStream`. A missing object adds a `warnings`
  entry and skips the file.
- Per collection: a `<title>.csv` next to its `.md`.
- Per space: `comments.json` with `[{ page_id, page_path, quote, block_id, resolved, comments: [{ author, created_at, text }] }]`,
  where deleted comments and threads are left out. It's only written when the space has threads.
- Last: `manifest.json` (validated with `ExportManifestSchema.parse` before writing) and `README.md` (the spec's
  text: what this is, Open in Obsidian, Import into Notion).
- `onProgress` is called after every 25 items and at the end. `total` = pages + files.

- [ ] **Step 1: Write failing tests**. Build a small workspace through the API: two spaces, a page with a sub-page
  linking across spaces, a collection with two rows and fields, an uploaded PNG under a page, a drawing block, an
  archived page that is linked to, and one comment thread. Run `buildExport` with `InMemoryObjectStorage` and a stub
  `renderDrawingSvg` returning `'<svg/>'`, then unzip with `yauzl`:
  - `every manifest document path exists in the zip`.
  - `every relative .md link resolves to a zip entry`: parse `](…)` targets in every `.md`, decode them, resolve them
    against the file's folder, and check they're in the entry set.
  - `front matter parses as YAML and has kinote_id`.
  - `the archived target is plain text and in unresolved_links`.
  - `collection csv has a header and two rows`.
  - `the png bytes equal the upload`.
  - `drawing has .excalidraw and .svg`.
  - `comments.json lists the thread`.
  - `a missing file object yields a warning and the export still finishes`: delete the PNG's object first.
  - `onProgress ends at total`.
- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/export.build.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(core): stream a workspace export zip`.

### Task 7: Worker: the watchdog, the build runner, expiry, and the email

**Files:**
- Create: `apps/worker/src/export/run.ts`
- Modify: `apps/worker/src/registry.ts`: add the `export.build` and `export.expire` handlers. Add
  `renderDrawingSvg` and `mailer?: Mailer` to `JobContext`.
- Modify: `apps/worker/src/runner.ts` and `apps/worker/src/main.ts`: pass `mailer` (from `createSmtpMailer` when
  `SMTP_URL` is set) and `renderDrawingSvg`.
- Test: `apps/worker/test/exportJobs.test.ts`

**Interfaces:**
- Consumes: `buildExport` (Task 6), `renderDrawingSvg` (Task 1), `exports` (Task 2), `trySend` (Task 2).
- Produces:
  - Job payload: `{ exportId: string }`. The idempotency key is `export:<exportId>` for `export.build` and
    `export-expire:<exportId>` for `export.expire`.
  - `startBuild(tenantId: string, exportId: string, ctx: JobContext): Promise<'started' | 'busy'>`. It's
    module-level, with at most one build per process.

The `export.build` run:
1. Load the export. If it's `ready`, `failed` or `expired`, return (the job completes).
2. If `heartbeat_at` is less than 90 s old, requeue in 60 s and return.
3. If `attempts >= 3`, set `failed`, with the error `The export failed three times. Start a new one.`, then return.
4. `startBuild`. If it returns `busy` (this process is already building), requeue in 60 s. Otherwise, increment
   `attempts`, set `running` and `heartbeat_at = now`, then requeue in 60 s.

The background build: a 30 s heartbeat timer and `onProgress` both update `heartbeat_at` and the progress counts,
`WHERE attempts = <mine>`. On success, set `ready`, `object_key`, `size_bytes`, `finished_at`, and
`expires_at = now + 7 days`, `WHERE attempts = <mine> AND status = 'running'`. If no row was updated, delete the zip
(a newer attempt owns the export). Then enqueue `export.expire` at `expires_at`, and send the mail:
- To: the requester's email.
- Subject: `Your Kinote export is ready`.
- Text: `Your export of <workspace name> is ready. Download it from workspace settings within 7 days: <publicUrl>/admin/workspace`.

On an exception, clear `heartbeat_at` so the next watchdog restarts the build. Use `requeueLater`, generalised to take
a delay.

The `export.expire` run: if `expires_at <= now` and the status is `ready`, delete the object (ignore "not found") and
set `expired`.

- [ ] **Step 1: Write failing tests**, using `runPendingJobsForTenant` and a fake clock where the runner supports one;
  otherwise set the rows directly:
  - `first run starts a build, which ends ready with a zip in storage and one mail`: `MemoryMailer` has 1 mail to the
    admin, and the text contains `/admin/workspace`.
  - `a fresh heartbeat makes the watchdog wait`: the job is requeued and no second build starts.
  - `a stale heartbeat restarts the build and increments attempts`.
  - `three failed attempts mark it failed`.
  - `a stale build cannot mark a newer attempt ready`: run a build with attempts=1 after the row was moved to
    attempts=2. The row stays `running` and the stale zip is deleted.
  - `expire deletes the zip and marks expired`.
  - `no mailer configured still ends ready`.
- [ ] **Step 2: Run** `pnpm vitest run apps/worker/test/exportJobs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it, plus the whole worker suite** `pnpm vitest run apps/worker`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(worker): build exports beside the job loop`.

### Task 8: API routes

**Files:**
- Create: `apps/api/src/routes/exports.ts`, registered in `apps/api/src/server.ts` like the other route plugins
- Test: `apps/api/test/exports.test.ts`

**Interfaces:**
- Consumes: `exports`, `ExportSchema`, `ExportListSchema` (Task 2), `requireTenantAdmin`.
- Produces:
  - `POST /api/v1/exports` (`config: { whenSuspended: 'allow' }`) → 202 `ExportSchema`. It inserts a `queued` row
    and enqueues `export.build` in one transaction, and writes the audit event `export.started`. On a unique
    violation of `exports_one_active_idx`, it returns 200 with the existing active export.
  - `GET /api/v1/exports` → `ExportListSchema`: the latest 10, newest first. Any `ready` export past `expires_at` is
    reported as `expired`.
  - `GET /api/v1/exports/:id/download` → 200 streams the zip. `content-type: application/zip`,
    `content-disposition: attachment; filename="<slug>-export-<date>.zip"`, `content-length`. It writes the audit
    event `export.downloaded`. It returns 404 `export_not_found` for an unknown id or another tenant's id, and 410
    `export_expired` for an expired one, and 409 `export_not_ready` when it isn't `ready`. Add these three codes to
    `packages/contracts/src/errors.ts` with sentences in the house style.

- [ ] **Step 1: Write failing tests**:
  - `member gets 403 on all three routes`.
  - `admin starts an export: 202, queued, one job enqueued`.
  - `starting twice returns the same export`, including two concurrent `app.inject` calls with `Promise.all` →
    the same id, and one row.
  - `suspended workspace can start an export` (set the billing state as `apps/api/test/admin.test.ts` or the
    usage-limit tests do).
  - `download streams the zip after the job ran`, using `runPendingJobsForTenant` with in-memory storage, then
    expect a body length equal to `size_bytes` and the right content-type.
  - `expired export: list says expired, download 410`.
  - `another tenant's export id is 404`.
- [ ] **Step 2: Run** `pnpm vitest run apps/api/test/exports.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it, plus** `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): workspace export routes`.

### Task 9: Console: the Export section in workspace settings

**Files:**
- Modify: `apps/web/src/lib/api.ts`: add `startExport(): Promise<ExportView>`, `listExports(): Promise<ExportView[]>`,
  and `exportDownloadUrl(id: string): string`
- Create: `apps/web/src/components/ExportSection.tsx`, rendered in `apps/web/src/routes/admin/workspace.tsx`
- Test: `apps/web/test/api.test.ts` (extend it), plus `e2e/export.spec.ts`

What it shows:
- The heading `Export workspace`, and a line saying the zip holds every space's pages, files and drawings as
  Markdown, which opens in Obsidian and imports into Notion; other members' Inbox items aren't included.
- The button **Export workspace**. It's disabled while one is queued or running.
- A list of recent exports: date, who started it, and status. Running shows `n of m`. Ready shows **Download** and
  `available until <date>`. Failed shows the error. Expired shows `Expired`.
- It polls `listExports` every 3 s while an export is queued or running.

- [ ] **Step 1: Write failing tests**: an api client test that `startExport` POSTs `/api/v1/exports`. An e2e test:
  the admin opens workspace settings, clicks Export workspace, sees the status move to Ready (with the worker
  running, as other e2e specs do), and Download returns a zip (`response.headers()['content-type']`).
- [ ] **Step 2: Run** `pnpm vitest run apps/web/test/api.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the unit test, then `pnpm e2e:local e2e/export.spec.ts` (or the repo's e2e command). Expected:
  PASS.
- [ ] **Step 5: Commit** `feat(web): export workspace from settings`.

### Task 10: Scale check and the hand checks

**Files:**
- Create: `scripts/export-load.ts`. It fills a scratch tenant with 3,000 pages and 2 GB of random files through core
  functions, runs `buildExport` against the dev stack's storage, and prints peak RSS (`process.memoryUsage().rss`
  sampled every second) and the elapsed time.

- [ ] **Step 1: Run** `pnpm tsx scripts/export-load.ts`. Expected: it finishes, with peak RSS under 500 MB. If it
  goes over, find what is held whole (most likely a page loop holding results, or a file read with `get` rather than
  `getStream`) and fix it.
- [ ] **Step 2: By hand, with the zip from the e2e workspace (or a demo-seeded one):**
  - Unzip it and open it as an Obsidian vault. Check that links between pages work, properties show, drawing SVGs
    show, and callouts render.
  - Import the zip into a Notion workspace (Settings → Import → Markdown & CSV). Check the page tree, links between
    pages, and whether collections arrive as databases.
  - Note the results in the PR description. Anything Notion handles badly goes into `readme.ts`'s Notion paragraph,
    or gets fixed in the format if the fix is small.
- [ ] **Step 3: Commit** `chore: export load script; README notes from round-trip checks`.
