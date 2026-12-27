# Operations

## Database roles

Two roles, two connection strings:

| Variable | Role | Used by |
| --- | --- | --- |
| `DATABASE_URL` | `kinote_app`: LOGIN, NOSUPERUSER, NOBYPASSRLS | api, collab, worker at runtime |
| `DATABASE_MIGRATE_URL` | the schema owner: a superuser, or a role with BYPASSRLS | `pnpm db:migrate` only |

`DATABASE_MIGRATE_URL` must be a superuser or a BYPASSRLS role. Row-level
security is enabled and FORCED on every tenant table (and on `tenants`), so it
applies to the table owner too; the migration chain creates those tables and
policies, and the SECURITY DEFINER functions `my_tenants` and
`tenants_with_due_jobs` run as the migration owner and must read across
tenants. A migration owner without BYPASSRLS would make those functions return
nothing. Never run a service with this URL.

`DATABASE_URL` is always `kinote_app`. It is created by
`infra/postgres/01-roles.sh` (baked into the postgres image by
`infra/postgres/Dockerfile`) on first initialisation of the data directory,
with the password from `APP_DB_PASSWORD`. The script is idempotent: re-running
it resets the role to LOGIN, NOSUPERUSER, NOBYPASSRLS and the current
password. If the migrations run first, `0004_grants` creates the role NOLOGIN;
run the script afterwards to give it a login. `packages/db/test/rls.pg.test.ts`
asserts the role has neither superuser nor BYPASSRLS and that every policy
compares the tenant column with `current_tenant_id()`.

## The app

`docker-compose.yml` (project `kinote`) is the whole app: postgres
(Postgres 17 + pgvector), MinIO, the one-shot `migrate`, the `api`, `collab` and
`worker` services built from the root `Dockerfile` (each runs its TypeScript
entry point with tsx), the Docling `extractor`, the internal `gridcraft` editor,
and the `web` console (the Vite build served by nginx, which proxies `/api`,
`/mcp`, `/collab` and `/gridcraft/`).

```sh
cp .env.example .env   # fill in the six secrets
docker compose up -d   # app on http://localhost:8080 (WEB_HOST_PORT)
```

This is the only app start; there is no host Vite process in the path. `pnpm
dev` is a thin wrapper that checks `.env`, builds every image, waits for the
healthchecks and prints the URL. The first `up` builds the Docling extractor
(several GB; about 2 GB RAM while it reads a file), so give it time. `pnpm web`
still serves only the console with Vite, for UI development against the stack;
`pnpm e2e` uses it as its test harness.

Host ports, all on 127.0.0.1: postgres 55543, MinIO 59000 (S3) and 59001
(console), api 8787, collab 1234, web 8080, GridCraft 8082. Each can be changed
in `.env` (`POSTGRES_HOST_PORT`, `MINIO_HOST_PORT`,
`MINIO_CONSOLE_HOST_PORT`, `API_HOST_PORT`, `COLLAB_HOST_PORT`,
`WEB_HOST_PORT`, `GRIDCRAFT_HOST_PORT`). Coolify does not use these host
mappings: its proxy routes the domain to the web container's port 80. API and
collab stay published for `pnpm e2e` and UI dev only; GridCraft's host mapping
exists only for `vite dev`.

If Docker Desktop shows a port as in use although no container holds it (a
leftover forward of `com.docker.backend`), restarting Docker Desktop clears it;
until then set another host port in `.env`.

MinIO comes from `pgsty/minio`, a community build (the official `minio/minio`
image is no longer published on Docker Hub), pinned by tag and digest. It is
the bundled default; in production set `S3_ENDPOINT` to a vetted external store
if you prefer one.

### External S3-compatible storage

Set `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` and `S3_REGION` in
`.env` (examples for AWS S3, Cloudflare R2 and Backblaze B2 are in `.env.example`).
The bucket is created on start if missing, so the key needs `CreateBucket` or the
bucket must already exist. Files above 8 MiB are written as S3 multipart uploads and
a failed upload is aborted, leaving no orphaned parts. `S3_FORCE_PATH_STYLE=false`
selects virtual-hosted addressing for providers that need it. To store larger files
raise `MAX_UPLOAD_BYTES` (at most 500 MB). Uploads stream through the api: each waits
in a temporary file (in `UPLOAD_TMP_DIR`, default the OS temp dir) while it is checked
and stored, so give that directory about `MAX_CONCURRENT_UPLOADS` × `MAX_UPLOAD_BYTES`
of free space. Memory stays flat whatever the file size.

Secrets have no defaults. Copy `.env.example` to `.env` (untracked) and fill
in `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `COLLAB_TOKEN_SECRET`,
`INTERNAL_SECRET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`, or export them.

```sh
pnpm stack:up                  # postgres + minio, then pnpm db:migrate from the host
TEST_DATABASE_URL=postgres://kinote_app:$APP_DB_PASSWORD@127.0.0.1:55543/kinote \
TEST_DATABASE_MIGRATE_URL=postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:55543/kinote \
  pnpm test:pg                 # real-Postgres RLS and job-claim tests
S3_ENDPOINT=http://127.0.0.1:59000 pnpm vitest run packages/shared/test/objectStorage.test.ts
docker compose up -d            # the whole app; migrate runs before the services
pnpm stack:down                # docker compose down -v: containers and data volumes are deleted
```

`pnpm test:pg` fails with a message naming `TEST_DATABASE_URL` and
`TEST_DATABASE_MIGRATE_URL` when either is unset, so a run that would have
skipped every real-Postgres test never reports success.

Database and object data live in the named volumes `kinote_pgdata` and
`kinote_miniodata`: they survive `docker compose restart`, `stop`/`start`
and a plain `docker compose down`; `docker compose down -v` (`pnpm stack:down`)
deletes them.

## GridCraft (XLSX editing)

The inline spreadsheet editor is the official
[GridCraft](https://github.com/storytold/gridcraft) web build, pinned at
**v0.19.1**:

- Release: `https://github.com/storytold/gridcraft/releases/download/v0.19.1/gridcraft-web-0.19.1.zip`
- SHA-256: `48c5d1b101befebb3c5ba3b7a14914f01c3207934813ed07dc4251b7ae116a78`

`apps/gridcraft/Dockerfile` downloads and checksum-verifies that release at
image build time; it is the upgrade point. The `gridcraft` compose service is
internal at `gridcraft:80`, and the web nginx owns the public `/gridcraft/`
path. Do not add a Coolify domain or a public port for it. The
`GRIDCRAFT_HOST_PORT` mapping (default 8082) is local-only, for `vite dev`.

The app still has one origin. The only CORS is on GridCraft's public static
assets, because the sandboxed iframe has an opaque origin; the API stays
same-origin and token-authenticated. The iframe uses
`sandbox="allow-scripts"` deliberately. **Never add `allow-same-origin`**: the
console's bearer token is in `localStorage`.

GridCraft's `?host=parent` bridge only answers a same-origin parent, so the
iframe loads `/gridcraft/host.html` instead. The image build derives it from
the release's `index.html` (canvas in `data-host="page"` mode) and adds
`host-relay.js`, which forwards the editor's events to the console as
`postMessage`s. The editor and the relay share the sandbox's opaque origin; the
console talks to the frame only through those messages.

Ctrl+S creates a new version through the normal file replacement path, keeps
the old version, and follows the space's review rules. Only editors viewing the
latest `.xlsx` see **Edit in GridCraft**; viewers and older versions stay
read-only. The Extend preview remains the default. `?page=` applies to the
preview only: GridCraft opens the first sheet, and editor preferences do not
persist in the sandbox.

GridCraft is alpha software. Test representative real workbooks before relying
on it; unsupported Excel features may be dropped in a saved copy, so never
overwrite the only copy.

### Upgrading GridCraft

1. Change `GRIDCRAFT_VERSION` and `GRIDCRAFT_SHA256` together in
   `apps/gridcraft/Dockerfile`. Never serve a newer build under an old
   checksum.
2. Rebuild and start: `docker compose up -d --build --wait`.
3. Smoke-test a workbook with formulas, fills, number formats, merged cells, a
   filter and a chart. Confirm the preview and GridCraft both render it, edit a
   cell, save with Ctrl+S, and confirm version 1 remains.
4. Check the real build's headers and MIME type:

```sh
curl -sI https://your-host/gridcraft/<asset>.js | grep -iE 'access-control|cross-origin|content-type'
curl -sI https://your-host/gridcraft/<asset>_bg.wasm | grep -iE 'access-control|cross-origin|content-type'
# Access-Control-Allow-Origin: *
# Cross-Origin-Resource-Policy: cross-origin
# Content-Type: application/wasm
```

Also confirm the iframe's `sandbox` is exactly `allow-scripts` and that
`document.querySelector('iframe').contentWindow.localStorage` throws.

## Coolify (Docker Compose)

The root `docker-compose.yml` is the deployment; no Coolify-specific compose
override is needed.

1. Create a Docker Compose resource from this repository, compose path
   `docker-compose.yml`, branch `main`.
2. In Environment Variables set `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`,
   `COLLAB_TOKEN_SECRET`, `INTERNAL_SECRET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`
   (the two token secrets need at least 32 random characters), and
   `TRUST_PROXY=2` (Coolify's proxy plus the web nginx). Do not set
   `DATABASE_URL` or `DATABASE_MIGRATE_URL`; the compose builds the internal
   ones. Set `S3_ENDPOINT` only for an external object store; otherwise the
   bundled MinIO is used. `AUTH_RATE_LIMIT_MAX`, `MAX_UPLOAD_BYTES` and the
   extractor settings can stay at their defaults.
3. Add the public domain to the **web** service with internal port **80**
   (Coolify can also generate one from `SERVICE_URL_WEB_80`). Do not add domains
   for `api`, `collab`, `gridcraft`, `postgres` or `minio`, and do not publish
   their ports.
4. Deploy. The first build includes the extractor (several GB; about 2 GB RAM
   while it reads a file). `migrate` runs once; `web` starts after the api and
   collab are healthy. Open the domain.

The browser reaches the api, MCP and the editing WebSocket through the web
nginx on one origin, so there is no CORS or second domain. The web blocks
`/collab/internal/*`; never publish `INTERNAL_SECRET`.

The compose also creates the cell's private network, `kinote-cell-<KINOTE_CELL>`
on `10.250.<KINOTE_CELL_INDEX>.0/24` (default `kinote-cell-shared`, index `0`,
so `10.250.0.0/24`). On it the api answers as `kinote-cell-<KINOTE_CELL>-api`.
The Kinote-SaaS control plane joins it at `10.250.<KINOTE_CELL_INDEX>.2`, an
address no container here takes (they draw from `.128` up), and calls
`http://kinote-cell-<KINOTE_CELL>-api:8787`. Set `CONTROL_PLANE_ALLOWED_IPS` to
that one address, not the range: Coolify attaches every service of the stack to
the network. Leave **Connect to Predefined Network** off: nothing outside the
stack needs the api, and on Coolify's shared network every container could
reach `/internal/`.

Every cell on a host needs its own name and index, because Docker refuses two
networks whose ranges overlap:

| Cell | `KINOTE_CELL` | `KINOTE_CELL_INDEX` | Subnet | Control plane's address |
| --- | --- | --- | --- | --- |
| Shared | `shared` (default) | `0` (default) | `10.250.0.0/24` | `10.250.0.2` |
| Second | e.g. `my1` | `1` | `10.250.1.0/24` | `10.250.1.2` |
| Third | e.g. `sg1` | `2` | `10.250.2.0/24` | `10.250.2.2` |

`10.250.0.0/16` must not be in use on the host. A new cell also needs the
Kinote-SaaS compose to list its network, and the console redeployed (see its
`docs/operations.md`). Changing the name or index of a running cell needs the
old network removed first (`docker network rm`), since Docker does not edit a
network in place.

Data lives in the named volumes `kinote_pgdata` and
`kinote_miniodata` (or your external S3). A deploy keeps them; `docker
compose down -v` deletes them. Back them up like any database. Upgrade with
`docker compose up -d --build`; the migration is idempotent.

The compose publishes the internal services on 127.0.0.1 for local tools and
the e2e suite; Coolify routes only the web domain to container port 80. For a
hard split, remove the `ports:` entries from `postgres`, `minio`, `api` and
`collab`; the web does not need them.

## Releases

A release is a git tag `vX.Y.Z` on `main`. Pushing it runs `.github/workflows/release.yml`, which builds every image
once (`postgres`, `migrate`, `api`, `collab`, `worker`, `extractor`, `gridcraft`, `web`), pushes each as
`ghcr.io/shinox-lab/kinote-<image>:X.Y.Z` with the version baked in (`KINOTE_VERSION`; the api reports it as
`kinoteVersion` on `GET /internal/v1/info`), then creates the GitHub release `vX.Y.Z` with generated notes.

```bash
git tag v0.2.0 && git push origin v0.2.0
```

- A tag with a suffix (`v0.2.0-rc.1`) makes a pre-release: use one to check the workflow before a real release.
  Kinote-SaaS offers only plain `X.Y.Z` releases for dedicated instances.
- GitHub creates each package private on its first push. Once per image, open the package in the organisation's
  **Packages** and set its visibility to **Public**, so a dedicated server can pull without credentials.
- `deploy/docker-compose.release.yml` runs a release from these images: the services of `docker-compose.yml` with
  `image:` in place of `build:`, no host ports, and the same environment plus `KINOTE_VERSION`. Coolify gives `web`
  the public domain (`SERVICE_URL_WEB_80`) and `api` a second one (`SERVICE_URL_API_8787`) for the control plane.
  `apps/api/test/releaseCompose.test.ts` fails when the two files drift apart: change both together.
- Moving an instance to an older release only works when that release has the same database migrations.
- **When pages can hold something new** (a property of a block the editor of the release before does not know), raise
  `EDITOR_FORMAT` in `packages/contracts/src/editor.ts` with it. A tab that was open before the release then still shows
  the page, may not write to it, and asks its person to reload; without that it would quietly drop the new property from
  every page it touched. The check has to be live before the first number it guards against: the release that brings it
  goes out before the one that raises `EDITOR_FORMAT` to 2 (pictures with a size, place and caption).

## Demo content

For a customer try-out, create a workspace for it (**Workspace menu → New
workspace**), then in **Settings → Spaces** click **Seed demo workspace**. That
adds Northwind Studio: three spaces (Clients needs review), a roadmap, a
handbook and two files. You stand in for Priya, the owner; Tomás, Mei and Jonah
are created as members, with an `@demo.example` address and no password, so
nobody can sign in as them. It runs in the background for a minute or two, while
the worker indexes the pages. Only an owner or admin sees the card, and only a
workspace with no spaces of its own (just the Inbox), no pages and no files can
be seeded; the api refuses anything else (`workspace_not_empty`).

Seeding marks the workspace as a demo (`tenants.plan = 'demo'`). From then on
the same card offers **Reset demo content**: it deletes everything in the
workspace (pages, files, comments, versions, collections, groups, audit, the
Inbox's items) except its members and the Inbox itself, removes the three demo
colleagues, closes live editing sessions, and seeds it again. Other members
keep their membership and get a grant on each new space again (viewers as
viewer; members as reviewer on Clients, editor elsewhere). Each customer
seeds their own workspace, so a reset only ever touches the people they
invited into it. A workspace that was never seeded can never be reset (`reset_demo_workspace`, migration `0036`,
checks the mark and only acts in the caller's own workspace). Uploaded files'
bytes from earlier runs stay in object storage (a few KB each).

**Deleting a workspace.** An owner can delete the workspace from **Settings →
Workspace**, after typing its name (`DELETE /api/v1/tenant`). A demo workspace
is purged at once: every row of it, and its three demo colleagues, are deleted
(`purge_demo_workspace`, migration `0036`). Any other workspace is only marked
`deleted_at`: it disappears for every member (sign-in to it, the workspace
list, invitations), its live editing sessions are closed, its slug becomes
`deleted-<id>` so the name can be used again, and its data stays in the
database (a `tenant.deleted` audit event records the old slug). Nothing purges
those yet, except a closed partner account (see [Partner accounts](#partner-accounts)); undelete by hand by clearing
`deleted_at` and restoring the slug (a partner's workspace: only with `partner restore`).
Members keep their accounts either way.

The PDF and XLSX come from `packages/core/src/demo/fixtures/`; after changing
`brandGuide` or `budget` in `packages/core/src/demo/content.ts`, run
`pnpm seed:fixtures` and commit the result.

## Model providers

The index is fixed at **2560 dimensions**. There is no `EMBEDDING_DIMENSIONS`
setting in this release: `chunks.embedding` and `embedding_cache.embedding`
are both `halfvec(2560)`.

Set `EMBEDDING_PROVIDER=openai` with an OpenAI-compatible embeddings server:

```sh
EMBEDDING_PROVIDER=openai
EMBEDDING_BASE_URL=https://your-host/v1
EMBEDDING_API_KEY=...
EMBEDDING_MODEL=Qwen/Qwen3-Embedding-8B
# Optional Qwen query-side instruction:
EMBEDDING_QUERY_INSTRUCTION=Given a wiki search query, retrieve relevant passages that answer the query
```

Set `ASK_PROVIDER=openai` for a generated answer from an OpenAI-compatible
chat server:

```sh
ASK_PROVIDER=openai
ASK_BASE_URL=https://your-host/v1
ASK_API_KEY=...
ASK_MODEL=...
```

Each base URL ends at the API root: the embedding client appends
`/embeddings`, the Ask client appends `/chat/completions`. The two providers
may use different hosts. A key is optional for a local endpoint without auth.
`EMBEDDING_BATCH_SIZE` (default 64), `EMBEDDING_TIMEOUT_MS` (30000),
`ASK_TIMEOUT_MS` (60000) and `ASK_MAX_TOKENS` (800) are the other bounds.

The routing model is set the same way with `ROUTER_PROVIDER=openai`,
`ROUTER_BASE_URL`, `ROUTER_API_KEY` and `ROUTER_MODEL` (bounds
`ROUTER_TIMEOUT_MS`, 60000, and `ROUTER_MAX_TOKENS`, 2000). It must support
`response_format: {"type": "json_object"}`. After a page or file is indexed it
writes the page's card and extracts the entity graph; a failure retries as a job
and never changes the version's status.

Migration `0022` queues cards and entity extraction once for everything already
indexed, using whichever router model the workers have when they pick the jobs
up. Configure `ROUTER_PROVIDER=openai` before upgrading, and roll the workers to
this release before or together with the api. Whenever the router model is set
or changed later, rebuild with the schema owner's connection:

```sh
DATABASE_MIGRATE_URL=postgres://postgres:...@host/kinote pnpm placement:rebuild
```

It only queues `version.card` and `version.entities` jobs (the same keys
indexing uses, so nothing is duplicated); the workers do the work.

Before a routing model files real captures, score it on the labelled set:

```sh
ROUTER_PROVIDER=openai ROUTER_BASE_URL=... ROUTER_MODEL=... \
EMBEDDING_PROVIDER=openai EMBEDDING_BASE_URL=... EMBEDDING_MODEL=... pnpm routing:eval
```

It seeds `packages/core/eval/routing/corpus.json` into a throwaway in-process
database, plans every capture in `captures.json` without changing anything,
and prints how many facts landed on the expected page and operation. It exits
non-zero below 90% or on any removal that would apply without a person (R2).
Add a labelled capture whenever routing gets something wrong in use.

**Data egress:** indexing sends each chunk's text to the embedding endpoint,
and Ask sends the question plus the retrieved passages to the chat endpoint;
the routing model receives indexed page text and chunk text.
Use a self-hosted or approved provider for sensitive wiki content.

The local stack and `pnpm e2e` keep `deterministic` for both providers, so no
network credentials are needed for tests.

### The 2560 migration

Migrations `0016`–`0018` drop the old HNSW index, truncate the derived
`chunks` and `embedding_cache`, change both columns to `halfvec(2560)`,
recreate the index, mark every indexed version `indexing`, and enqueue one
`version.index` job for it. Pages, files, versions and audit history are kept;
search is empty for a document until its reindex job completes. **Configure
the final embedding provider before the migrate service runs**, or the index
will be rebuilt with the deterministic provider. Changing the model after
that requires rebuilding the derived index again; this release has no
automatic model-switch command.

This migration is a maintenance window, not an online migration. Stop the old
writers first, then let the one-shot `migrate` service finish before the new
api and worker start:

```sh
docker compose stop api worker
docker compose up -d --build
```

The migration locks `versions` before the chunks table, the same order an
index job uses, so an in-flight writer cannot deadlock it. The worker—not the
one-shot `migrate` service—drains the reindex jobs. Do not run an old 1536
api or worker during the window.

Search and Ask make a synchronous query-embedding call. If it fails, both
return `503 search_unavailable`. If the Ask model itself fails, Ask returns
`503 llm_unavailable`; there is no extractive fallback. Search results remain
available beside the error.

The real Qwen endpoint and chat model need the deployment's own base URLs,
model IDs and keys. The fake-HTTP provider tests cover request shape,
batching, dimensions, timeouts and error mapping; the deployment live check
is a paraphrase search plus an Ask answer with the passage citation.

## Behind a reverse proxy

The api keys the sign-up and sign-in rate limit on the client IP. Behind a
proxy that IP comes from `X-Forwarded-For`, and `TRUST_PROXY` says how much of
that header to believe:

| `TRUST_PROXY` | Client IP | Use |
| --- | --- | --- |
| `false` (default outside compose) | the TCP peer; the header is ignored | no proxy in front, e.g. the api run directly on the host. Behind a proxy every user shares the proxy's bucket. |
| `1`, `2`, ... (hop count) | the address that many hops from the right of the header | **recommended** behind a single proxy: the number of proxies in front of the api. The api must then be reachable only through them (a direct client would count as a proxy). |
| `true` | the leftmost address | avoid: a client-supplied `X-Forwarded-For` is trusted, so a client can pick a fresh rate-limit bucket per request and evade the limit. |

The edge proxy must overwrite `X-Forwarded-For` or append the address it saw
(nginx `proxy_add_x_forwarded_for`, Caddy and most load balancers do), never
pass a client's header through unchanged as the last entry.

Behind Coolify there are two proxies — Coolify's own proxy and the web nginx —
so set `TRUST_PROXY=2` there. Locally the web nginx is the only proxy, so
docker-compose.yml defaults to `1`; add one for each further proxy in front.
Only count proxies that append to the header; the web nginx does. `false`
behind the web nginx would put every user in the nginx's bucket, so one
client's failed sign-ins would lock everyone out; the api logs a warning when
it sees `X-Forwarded-For` with `TRUST_PROXY=false`.

The edge must also not expose the collab server's internal endpoints: block
`/internal/*` on the public collab host (only the api calls them, over the
internal network: flush, replace-blocks and revoke, which closes live editing
sockets after a member, grant or group change), and never hand `INTERNAL_SECRET` to anything outside the
api and collab services. The web nginx blocks `/collab/internal/*`; the collab
service has no public host port. The secret is the only barrier on those paths.

## Plans and usage

Kinote can hold each workspace to limits on seats, storage, AI credits and
indexing credits (design: `docs/superpowers/specs/2026-11-03-plans-usage-quotas-design.md`).
The limits are numbers set from outside through the control-plane API
(`docs/control-plane-api.md`); Kinote knows nothing of plan names or prices.
A workspace with no limits set is unlimited, so an install that sets none of
the settings below behaves as before. Usage is still metered and shown.

| Setting | Default | Meaning |
| --- | --- | --- |
| `MODEL_CREDIT_RATES` | unset (every call 0 credits) | Model id → credits per 1,000 input and output tokens, plus `default` for models not listed (a warning is logged once per model). Inline JSON or a path to a JSON file. A bad value stops the service at startup. Deterministic models are free unless listed. |
| `CONTROL_PLANE_TOKENS` | unset (API off: `/internal/v1/` is 404) | Comma-separated bearer tokens, each at least 32 characters. List two while rotating. |
| `CONTROL_PLANE_ALLOWED_IPS` | empty (any address) | Comma-separated addresses or CIDRs allowed to call `/internal/v1/` (403 otherwise, before the token). Dedicated instances set it to the control plane's outbound address. |
| `CONTROL_PLANE_TRUST_PROXY` | `0` (the address that connected) | Proxies in front of `/internal/v1/` for the allowlist only; `TRUST_PROXY` does not apply there. `0` when the control plane calls the api directly (shared deployment); `1` on a dedicated instance, reached through the edge proxy. See `docs/control-plane-api.md`. |
| `KINOTE_CELL` | `shared` | The cell's name: its network is `kinote-cell-<name>` and the api's alias on it `kinote-cell-<name>-api`. Unique per host. |
| `KINOTE_CELL_INDEX` | `0` | The cell's number, 0 to 255: its network is `10.250.<index>.0/24` and the control plane joins it at `10.250.<index>.2`. Unique per host. |
| `BILLING_URL` | unset | Where Upgrade links point; shown only to owners and admins, and to anyone refused a new workspace by the free-workspace cap. |

With Docker Compose (and Coolify) the three settings are passed through `docker-compose.yml`. Prefer inline JSON for
`MODEL_CREDIT_RATES` there: a file path must be mounted into every service container (api, worker and collab all
check it at startup and refuse to start when it cannot be read).

The control plane can also set the models and the rate table (`PUT /internal/v1/model-settings`, feature
`model_settings`): what it stores wins over `ASK_MODEL`, `ROUTER_MODEL`, `EMBEDDING_MODEL` and `MODEL_CREDIT_RATES`,
which stay as the fallback, and every process picks a change up within 30 seconds. The `*_PROVIDER`, `*_BASE_URL` and
`*_API_KEY` settings stay here: a model can only be chosen for a role whose provider is `openai`, and it must be served
by that endpoint. A workspace can have its own Ask model and a credit multiplier (both set with its limits). Changing
the embedding model re-indexes every workspace in the background (vector search skips chunks from the old model until
then); changing the router model rebuilds placement. That work is not charged to workspaces.

`/internal/` must not be exposed through the public reverse proxy. The web
nginx only forwards `/api/`, `/mcp` and `/collab`, so it is not; keep it that
way on any other proxy in front of the api. The token is a second guard, not
the only one.

Storage counts every stored file version, old versions included. Archiving a file keeps its versions, and nothing
purges version rows yet, so a workspace's storage only grows: at its storage limit it needs a higher limit to upload
again.

### Hosted shared deployment (open sign-up)

On a deployment where anyone may sign up (hosted Kinote's shared deployment, managed by Kinote-SaaS), new workspaces
must never start unlimited. The control plane pushes **defaults** (`PUT /internal/v1/defaults`): every workspace
created afterwards starts on those limits and plan, and one person may own only `maxFreePerOwner` workspaces on that
plan (more answers `free_workspace_limit`, with the Upgrade link). Nothing is set in Kinote by hand; without defaults
(any self-hosted install) creation is unchanged. Order:

1. Set `SMTP_URL` (sign-ups must confirm their email before they can create a workspace) and `CONTROL_PLANE_TOKENS`.
2. Set `BILLING_URL` to the control plane's billing area, `<PORTAL_BASE_URL>/portal`.
3. Register the deployment in Kinote-SaaS and wait until its "Public sign-up" panel shows the defaults pushed.
4. Only then set `SIGNUP_MODE=open`.

`TENANT_DAILY_AI_ACTIONS` stays as a safety net against runaway loops. It is
not billing: plan limits are credits, set per workspace.

## Emails

Every email is one template (`packages/shared/src/email/render.ts`) with an HTML and a plain-text part; the
wording of all of them is in `packages/shared/src/email/en.ts`. Outside production the api serves every email with
sample data at `/dev/emails` (`?format=text` for the text part). With no `SMTP_URL`, none are sent.

Settings (api and worker): `SMTP_URL`, `MAIL_FROM` (`Kinote <hello@getkinote.app>`), `PUBLIC_URL` (links), and,
optional, `MAIL_REPLY_TO` (`support@getkinote.app`), `MAIL_COMPANY_LINE` (the footer's company line) and
`MAIL_SUPPORT_ADDRESS` (the footer's "write to"). Until getkinote.app mail is set up, use `hello@shinox.com.my`
for both addresses. A failed send is logged and never fails the request that caused it.

| Email | To | When | Sent by |
|---|---|---|---|
| Confirm your email | the new account | sign-up with email on (link works for a day) | api |
| Someone tried to create an account | the existing account | sign-up with a taken address | api |
| Confirm your Kinote login | the address given | someone a partner let in sets up a login of their own (link works for a day, with the password they chose) | api |
| This email already has a Kinote account | the existing account | the same, with a taken address | api |
| Set a new password | the account | "Forgot your password?" (link works for an hour) | api |
| Invitation | the invitee | an invitation with "send email" (20 an hour per workspace) | api |
| Welcome | the person | the first time their address is confirmed | api |
| Password changed | the person | change password, or a reset link used (not a new instance's setup link) | api |
| New connection | the person who added it | an agent token issued, a source added, an app signed in with OAuth | api |
| Workspace deleted | every member, owners included | an owner deletes the workspace | api |
| Close to a limit / limit reached | owners and admins | the worker's sweep, every 10 minutes: credits over / exhausted, indexing paused (not for billing suspension), storage at 80% / full, every seat taken. Once per workspace, billing period and kind (`limit_notices`). | worker |



`playwright.config.ts` runs the specs in `e2e/` (Chromium; install it once with
`pnpm exec playwright install chromium`). Two ways to run them:

```sh
pnpm e2e         # compose stack (infra/e2e.sh), then playwright test
pnpm e2e:local   # no Docker: e2e/harness/local-stack.ts, stopped again afterwards
```

`pnpm e2e` exports `EMBEDDING_PROVIDER=deterministic` and
`ASK_PROVIDER=deterministic` (passed through to the containers by
docker-compose.yml), `AUTH_RATE_LIMIT_MAX=1000` (the specs sign up more accounts
than the default 10 a minute allows) and `EXTRACTOR_MODE=fake` (the suite's files
carry a `FAKE-EXTRACT` line), runs `pnpm stack:up`, starts `api`, `collab` and `worker`
with `docker compose up -d --build --no-deps`, waits for them, and runs the
specs; Playwright serves the console with `vite dev` on 5173 against 8787 and
1234. This is the one place Vite serves the console; the production app is the
web service. The stack stays up afterwards (`pnpm stack:down` deletes it and its
data). Port 5173 must be free: Playwright never adopts a dev server already
running there (it could proxy to another stack); `E2E_WEB_PORT=<port> pnpm e2e`
uses another.

`pnpm e2e:local` runs the api, collab and worker in one Node process on an
in-memory PGlite database, builds the console and serves it with `vite preview`.
Ports and timings come from the environment: `E2E_API_PORT` (18787),
`E2E_COLLAB_PORT` (11234), `E2E_WEB_PORT` (15173), `E2E_WORKER_POLL_MS` (250),
`E2E_COLLAB_DEBOUNCE_MS` (300) and `E2E_COLLAB_MAX_DEBOUNCE_MS` (1000). Nothing
is left running after the run. The specs submit pages explicitly, so they do not
wait for a space's quiet window (a space setting, 10 s at least).

## Files

Uploads are limited by `MAX_UPLOAD_BYTES` (default 50 MB). The worker reads TXT, MD and CSV itself; PDF, Office files and
images go to the extractor service. The compose stack includes the Docling extractor and `EXTRACTOR_MODE=http` is the
default, with `EXTRACTOR_URL=http://extractor:8000`. `off` is a deliberate text/CSV-only run; `fake` is for tests. If the
extractor is stopped (or set off), a file that needs it waits and fails with a plain sentence after its retries, and
**Retry** recovers it once the extractor is up. `EXTRACTOR_TIMEOUT_MS` (default 240 s, at most 270 s) stays below the
worker's 300 s job lease. Extracted text above `MAX_EXTRACTED_CHARS` fails the file with a sentence; it is never
truncated. The api and worker create the S3 bucket at start when it is missing.

The extractor (Docling, `apps/extractor`) is part of `docker compose up -d`; its models are baked into the image at build
time, so the first build downloads several gigabytes. It needs about 2 GB of memory while it reads a file (about 1 GB at
rest) and a 5 GB image; see `docs/live-checks/2026-10-slice-2-live-check.md` for measured numbers.

The console's viewers (Markdown, DOCX, XLSX, PDF) load on demand. `pnpm web:build && pnpm bundle:report` prints the
size of every chunk and fails if a viewer library is in the entry chunk (set `BUNDLE_BASELINE_KB` to also guard its size).

The XLSX preview uses `@extend-ai/react-xlsx` 0.18.1 (MIT). It is still a lazy chunk, but a cold first open downloads
about 2.3 MB gzip (viewer JS, the Duke WASM, the worker and a font fallback) before the workbook. The web nginx must
gzip `.js`, `.mjs`, `.css` and `.wasm` and serve `.wasm` as `application/wasm`; without that the WASM is 4.4 MB instead
of 1.66 MB. The preview is capped at the existing 25 MB `PREVIEW_LIMIT_BYTES`; a larger file is a download card and its
bytes are never fetched. A corrupt or timed-out workbook also falls back to the download card. The DOM renderer is the
accessibility choice: a 10k × 20 workbook is about 1.6 s and 33 MB JS heap on the benchmark machine, and a 50k × 20
workbook about 6.5 s and 120 MB. The 25 MB cap bounds the input; it is not a hard heap cap.

When a file ends in "Extraction failed", the extractor's log has one line saying why (`docker compose logs extractor`):
`unreadable (pdf, 80918 bytes): status=…` for a file Docling could not read, `timed out (…)` for one over
the 200 s limit per document (scans take the longest, so a slow server hits it on them first). The
file's name is never logged; match the line by time, type and size.

The extractor shares an internal network with the worker only: no internet, no database, no object storage. The worker
sends the bytes and gets text back. With the extractor stopped, TXT, MD and CSV still work, audio and video are stored
for download, and other files wait for it and fail with a plain sentence after their retries (Retry recovers them).
`EXTRACTOR_MODE=fake` (tests, `pnpm e2e` and `pnpm e2e:local`) reads the text a test file carries after a
`FAKE-EXTRACT` line instead.

**Small pictures.** A picture's or PDF's small pictures (320 and 640 px WebP, upright, without camera or place) are made
by the extractor's `POST /thumbnails` after the upload, as the job `file.thumbnail`, and kept beside the file's bytes
(`thumb-320.webp`, `thumb-640.webp`). `versions.thumbnail` is `ready`, `none` (nothing to make: another type, damaged,
above 50 megapixels, too slow) or null (not yet). Files from before get theirs from a sweep in the worker, five a minute,
newest first; a file whose job was lost is picked up by the same sweep. With the extractor away they wait, and lists show
the file's icon. To make them again: `update versions set thumbnail = null where id = '…';`

**Which pages show a file** (`page_files`) is written when a page is saved. A sweep in the worker fills it in once for
pages from before, and then finds nothing to do.

## Sources (the upload API)

A *source* lets a script keep files in a space without a person in the loop. A tenant owner or admin creates one
(`POST /api/v1/sources`: a name and one target space, never the Inbox), then issues it a token
(`POST /api/v1/sources/:id/tokens`). The token is shown **once**, in that reply; only its hash is stored. Anyone who
holds it can send files into that one space as "System · {source name}" and nothing else: it opens no other route.

```sh
API=https://wiki.example.com
TOKEN=lwsrc_...            # from the reply of POST /api/v1/sources/:id/tokens

# Create or replace a file. The external id is yours (1 to 256 characters). A slash may be sent as it is
# or as %2F; characters such as ? and # must be URL-encoded.
curl -X PUT -H "Authorization: Bearer $TOKEN" -F "file=@report.pdf" "$API/api/v1/source/files/reports/2026-q3"

# Remove it. It leaves search at once.
curl -X DELETE -H "Authorization: Bearer $TOKEN" "$API/api/v1/source/files/reports/2026-q3"
```

- **Sending the same bytes again** does nothing (`200`, `"unchanged": true`). Different bytes add a new version; the
  old one keeps answering until the new one is read and, where review applies, approved.
- **Review.** A source's files wait for a reviewer unless the source is **trusted** (`PATCH /api/v1/sources/:id` with
  `"trusted": true`). A trusted source still waits for review in a space that requires it. The switch applies to files
  read from then on; a file already waiting stays waiting.
- **Removed at source.** After a `DELETE` the file is withdrawn and stays listed with "Removed at source" until an editor
  dismisses it (`POST /api/v1/files/:id/dismiss-removal`, which archives it). A file someone moved by hand stays where
  they put it, withdrawn, and is archived like any file; if a person uploads a corrected copy of such a file they take it
  over (it is no longer marked removed). Sending the id again brings the file back as a new version.
- **A file a person archived on purpose** is not touched by a `PUT`: the script gets `409` until the file is restored.
- **Pausing** a source (`"status": "paused"`) makes every one of its tokens answer `401` until it is resumed. A source
  is never deleted.
- **Rotating a token:** issue a new token, switch the script to it, then revoke the old one
  (`DELETE /api/v1/sources/:id/tokens/:tokenId`). Tokens can carry an expiry (`expires_in_days`); by default they do not
  expire. A revoked, expired or paused source's token, a token for another organisation and a malformed token all get the
  same `401`, so a failed call says nothing about why.

## Partner accounts

A partner opens a workspace for each of its clients through `/api/v1/partner` ([partner-api.md](partner-api.md)). Partners
and their credentials are made in the control plane's console, or on the server, never in the web app. In Docker, run each command as
`docker compose exec api node_modules/.bin/tsx apps/api/src/cli/partner.ts <command>`; outside it, `pnpm partner <command>`.

| Command | What it does |
|---|---|
| `create shinox "Shinox"` | Makes the partner. Its key (`shinox`) is what the control plane knows it by |
| `issue shinox` | Prints a new credential, once. Hand it over privately, never in a chat or a repository |
| `list shinox` | Its credentials: first characters, when made and last used, whether revoked |
| `revoke <credential id>` | Stops a credential at once |
| `restore shinox <external id>` | Brings a closed account back within its 30 days. Its keys stay revoked; the partner asks for a new one |

**Before the first client,** mark the partner's account in the control plane (its key and the included plan), or its
workspaces wait there as Unassigned. `PUBLIC_URL` must be set: without it accounts cannot be opened.

**Replacing a credential** needs no downtime: `issue` a new one, let the partner switch, check `list` for the old one's
last use, then `revoke` it.

**Who owns the workspaces.** Each partner has a service user, `partner-<key>@partners.invalid`. Nobody can sign in as it, it
gets no mail and takes no seat. Do not remove it from a workspace: the client's keys would stop working.

**The client's people.** A person a partner lets in by a sign-in link is a user `person-<uuid>@partners.invalid` with no
password, made for that one workspace: a member who edits the client's space and reads its Website space. They take no
seat and get no mail. What they may call is a list in the API (`ALLOWED_ROUTES` in `apps/api/src/auth/partnerPeople.ts`);
**a new address is closed to them until it is added there.** Sessions last 12 hours. If a partner's dashboard may have let
the wrong people in, have the partner suspend the account: that signs everyone out.

**The fixed folders.** People, staff included, cannot rename, move or delete the seven folder pages (`folder_fixed`).
The partner's key can.

**Closed accounts are erased.** Once a day (and when it starts) the worker erases accounts closed 30 days ago or more:
everything stored under the workspace's id in object storage, then every row. This cannot be undone. The S3 user therefore
needs permission to **list** the bucket (`s3:ListBucket`) as well as to delete objects. In a bucket that keeps old
versions, also set a rule that removes them, or the erased files stay as old versions. If an erase fails, the worker logs
`erasing a closed partner account failed` and tries again the next day. The same line with `not due` means someone
brought the workspace back by hand instead of with `restore`: nothing was erased, but to the partner it is still closed.

**A client who moved to paying Kinote directly is still the partner's account here:** the partner can suspend or close
it, and closing erases it after 30 days. There is no command to release one yet. Before the first such upgrade, decide
how to release clients.

**What was done** is in the table `partner_events`: which credential did what to which client, when, and how it ended. It
holds no names, content or secrets, and stays after an account is erased.

**Checking a release.** `PARTNER_CREDENTIAL=… pnpm partner:check run --url https://…` opens two test accounts, checks them,
times how long new pages take to be searchable, and closes them. If the slowest page takes over 10 seconds, run a second
worker beside the first (`docker compose up -d --scale worker=2`): workers share the queue safely.

## Database client

`initDb({ url })` creates one pool per process. Calling it again replaces the
instance and closes the previous pool in the background. Errors on idle pool
connections (for example a database restart) are logged with their message
and SQLSTATE only, never the connection string, and do not crash the process.
