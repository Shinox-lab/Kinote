# Control-plane API (`/internal/v1/`)

How a control plane (Kinote-SaaS) sets a workspace's limits, adds credit top-ups and reads usage. Kinote stores
numbers only: it knows nothing of plan names, prices or payments. Design:
`docs/superpowers/specs/2026-11-03-plans-usage-quotas-design.md`. Zod schemas: `packages/contracts/src/internal.ts`.

## Turning it on

The API exists only when `CONTROL_PLANE_TOKENS` is set (see `docs/operations.md`, "Plans and usage"). Unset, every
`/internal/` path answers 404.

`/internal/` must not be exposed through the public reverse proxy. The web nginx forwards only `/api/`, `/mcp` and
`/collab`, so it is not; call the api over the internal network. The token is a second guard.

## Authentication

```
Authorization: Bearer <token>
```

`CONTROL_PLANE_TOKENS` is a comma-separated list (each token at least 32 characters), so a token can be rotated: add
the new one, move the control plane to it, then remove the old one. Tokens are compared by SHA-256 in constant time.
A missing or wrong token answers `401 unauthenticated`. A console session is not a token.

`CONTROL_PLANE_ALLOWED_IPS` (comma-separated IPv4/IPv6 addresses or CIDRs, e.g. `203.0.113.10,10.0.0.0/8`) limits
which client addresses may call the API at all. A request from any other address answers `403 forbidden` before the
token is looked at. Empty or unset: any address.

The address checked is set by `CONTROL_PLANE_TRUST_PROXY`, not `TRUST_PROXY` (which counts the proxies in front of the
public routes):

- `0` (the default): the address that connected; `X-Forwarded-For` is ignored. This is the shared deployment, where
  the control plane calls the api directly over a private network. Set the allowlist to the control plane's address on
  that network, not the network's whole range, which also holds Kinote's own containers.
- `1`: one proxy in front that sets `X-Forwarded-For` itself, and the entry it added is checked. Dedicated instances,
  whose API is reachable from the internet through the edge proxy, use `1` with the allowlist set to the control
  plane's outbound address.

Honouring `X-Forwarded-For` from a caller that connects directly would let it name an allowed address, so never set
`CONTROL_PLANE_TRUST_PROXY` above the number of proxies actually in front of `/internal/`.

## Conventions

- Bodies are JSON with camelCase fields. Credits are numbers with up to 3 decimals; bytes and seats are integers.
- `null` for a limit means unlimited.
- Errors use Kinote's usual shape: `{ "error": "<code>", "message": "<sentence>" }`, with `issues` on `400 validation_failed`.
- Every write records an audit event in the workspace (`limits.updated`, `credits.topup`, `billing.state_updated`) with actor type `system`,
  actor id `00000000-0000-0000-0000-000000000000` and `payload.by = "control_plane"`.
- **Within `v1` changes are additive only** (new fields, new endpoints, new `features`). Anything that would break a
  client becomes `v2`. Clients must ignore fields they do not know.

## Usage numbers

`usage` objects (in `/tenants/:id` and `/usage`) are computed the same way:

| Field | Meaning |
|---|---|
| `period` | Start date of the period (UTC, `YYYY-MM-DD`). Periods start on the workspace's `periodAnchorDay`. |
| `periodEnd` | When the period ends (exclusive, ISO). |
| `creditsUsed` | Capture and Ask credits used this period. |
| `indexCreditsUsed` | Indexing credits used this period. |
| `creditsTopup` | Credits added to this period by top-ups. |
| `storageBytes` | Stored file bytes now: every stored file version. Archiving a file does not free its bytes (there is no purge yet), so this only grows. |
| `seats` | Members plus pending invitations, both not viewers. Agents never count. |
| `state` | `unlimited`, `ok`, `warn` (≥ 80% of limit + top-ups), `over` (≥ 100%), `exhausted` (≥ grace limit: Capture and Ask are refused). |
| `indexHeld` | Indexing waits for the period's end (index credits at their limit + grace). |

## Endpoints

### `GET /internal/v1/info`

```json
{ "kinoteVersion": "0.1.0", "apiVersion": 1, "features": ["limits", "usage", "topups", "billing_state", "default_limits", "partner_credentials", "model_settings"] }
```

`deployId` is `KINOTE_DEPLOY_ID` when set (absent otherwise): the control plane sets a new one on every deploy of a
dedicated instance, so it can tell the new containers from the old ones. `kinoteVersion` is `KINOTE_VERSION`, which release images carry (`X.Y.Z` for the tag `vX.Y.Z`); an image built from
source reports the api package's version instead.

### `GET /internal/v1/tenants?after=<id>&limit=<n>`

Every workspace, deleted ones included, in creation order. `limit` defaults to 100 (at most 500). `next` is the id to
pass as `after` for the next page, or `null` on the last page.

```json
{
  "tenants": [
    {
      "id": "6f1c…",
      "slug": "acme",
      "name": "Acme",
      "plan": "team",
      "createdAt": "2026-11-03T10:00:00.000Z",
      "deletedAt": null,
      "ownerEmail": "owner@acme.example",
      "seats": 4,
      "billingState": { "state": "ok", "manageUrl": null },
      "partner": null
    }
  ],
  "next": "6f1c…"
}
```

`partner` is the key of the partner that opened the workspace through the partner API (`docs/partner-api.md`), or `null`.
Such a workspace is owned by the partner's service user, so `ownerEmail` is `null` until a person owns it, and the
service user takes no seat. A server from before partners leaves the field out; treat that as `null`.

**Paging, not `updatedSince`.** The spec's `updatedSince` filter was replaced by keyset paging on
`(createdAt, id)`. New workspaces always come last, so a control plane picks up sign-ups by paging on from the last
id it saw.

### `GET /internal/v1/tenants/:id`

One workspace with its limits (`null`: none) and current-period usage. A deleted workspace is returned with
`deletedAt` set. Unknown: `404 tenant_not_found`. It carries `billingState` as in the listing (a server without
the `billing_state` feature leaves the field out; treat that as `ok`) and `partner` as in the listing.

```json
{
  "id": "6f1c…", "slug": "acme", "name": "Acme", "plan": "team",
  "createdAt": "2026-11-03T10:00:00.000Z", "deletedAt": null, "ownerEmail": "owner@acme.example", "seats": 4,
  "limits": {
    "seats": 5, "storageBytes": 10737418240, "creditsPerMonth": 2000, "indexCreditsPerMonth": 5000,
    "gracePercent": 10, "periodAnchorDay": 1
  },
  "usage": {
    "period": "2026-11-01", "periodEnd": "2026-12-01T00:00:00.000Z",
    "creditsUsed": 1650.125, "indexCreditsUsed": 812.5, "creditsTopup": 0,
    "storageBytes": 52428800, "seats": 4, "state": "warn", "indexHeld": false
  }
}
```

### `PUT /internal/v1/tenants/:id/limits`

Replaces the workspace's limits and sets its plan label. Idempotent. Answers the workspace as `GET /tenants/:id` does.

```json
{
  "plan": "team",
  "seats": 5,
  "storageBytes": 10737418240,
  "creditsPerMonth": 2000,
  "indexCreditsPerMonth": 5000,
  "gracePercent": 10,
  "periodAnchorDay": 1
}
```

`plan` (1–40 characters) is a display label. `seats`, `storageBytes`, `creditsPerMonth` and `indexCreditsPerMonth` are
required: an integer ≥ 0, or `null` for unlimited. `gracePercent` (0–100, default 10) and `periodAnchorDay` (1–31,
default 1) are optional. A period starts on that day at 00:00 UTC; in a month without it, on the month's last day
(day 31: 31 Jan, 28 Feb, 31 Mar).

Optional, with feature `model_settings`: `askModel` (1–200 characters, or `null`: the deployment's model) is the model
Ask answers this workspace with; `creditMultiplier` (0–10, default 1) multiplies every charge. Like the other fields
they are replaced on every PUT: a body without them sets `null` and `1`. `creditMultiplier` has at most 3 decimals.
A non-null `askModel` while `ASK_PROVIDER` is `deterministic` is refused: `422 invalid_model_settings` (field `askModel`).

A body of `null` removes every limit and sets the plan label back to `standard`: the workspace is unlimited at once.

Every PUT releases indexing that was held at the limit; jobs still over a new limit are held again when they run.
Lowering a limit below current usage removes nobody and deletes nothing: the workspace cannot add people, files or AI
actions until it is back under. Unknown or deleted workspace: `404 tenant_not_found`.

### `POST /internal/v1/tenants/:id/topups`

Adds credits to the **current period's** Capture and Ask pool (never to indexing). A top-up does not carry over to the
next period.

```json
{ "credits": 500, "idempotencyKey": "order-8812" }
```

`201` with the workspace (as `GET /tenants/:id`) when added. Repeating an `idempotencyKey` adds nothing and answers
`200` with the same body shape. Unknown or deleted workspace: `404 tenant_not_found`.

### `PUT /internal/v1/tenants/:id/billing-state`

Where the workspace stands with its payments. Feature `billing_state`.

```json
{ "state": "past_due", "manageUrl": "https://billing.example.com/portal" }
```

| `state` | Effect |
|---|---|
| `ok` | Nothing. |
| `past_due` | Everything works; owners and admins see "Payment failed — update billing", linking to `manageUrl`. |
| `suspended` | Read-only: every write answers `423 workspace_suspended` (sign-in, sign-out and reads still work), AI is refused, background indexing is held, and live editing reconnects read-only. Every member sees "This workspace is suspended"; owners and admins also get the `manageUrl` link. |

Both fields are required; `manageUrl` may be `null`. Answers `200` with the workspace (as `GET /tenants/:id`).
Repeating the same body changes nothing and writes no audit event. Lifting a suspension lets held indexing run at
once. Unknown or deleted workspace: `404 tenant_not_found`.

### `POST /internal/v1/bootstrap`

Sets up a new dedicated instance's first owner. Body `{ "email": "owner@acme.test", "workspaceName": "Acme HQ" }`;
answers `201`:

```json
{ "userId": "…", "tenantId": "…", "setupUrl": "https://acme.kinote.example/reset-password/lwe_…" }
```

It creates a user for `email` with no usable password and the workspace `workspaceName` they own, then a single-use
`setup` link (72 hours) that sets their password on the reset-password page and signs them in. Called again for the
same email while that person has not set a password: no new user or workspace, a new link (older ones stop working).
Refused with `409 already_set_up` once anyone has a password, or for another email while someone else exists. The link
uses `PUBLIC_URL`; without it the call answers `500`.

### `GET /internal/v1/defaults` and `PUT /internal/v1/defaults`

Limits every new workspace starts with, until the control plane sets its own. Feature `default_limits`.

```json
{ "plan": "free", "seats": 3, "storageBytes": 1073741824, "creditsPerMonth": 100, "indexCreditsPerMonth": 200, "gracePercent": 10, "maxFreePerOwner": 2 }
```

The limit fields work as in `PUT /tenants/:id/limits` (`null` is unlimited; `gracePercent` defaults to 10; no
`periodAnchorDay`: a new workspace's periods start on the day it was created, 1–31, on the last day in shorter months). `maxFreePerOwner`
(`null`: no cap) is how many live workspaces on `plan` one person may own: creating another answers
`409 free_workspace_limit`; workspaces on other plans do not count. `askModel` and `creditMultiplier` are optional,
as in the limits, and copied to each new workspace. `PUT` with `null` removes the defaults, and new
workspaces are unlimited again, as they are when nothing was ever set. Both answer `{ "defaults": … | null }`.
Workspaces that already exist are not changed.

### `GET /internal/v1/model-settings` and `PUT /internal/v1/model-settings`

The deployment's models and credit rate table. Feature `model_settings`. Each field is a model id as the provider
names it (case-sensitive), or `null` to use the env (`ASK_MODEL`, `ROUTER_MODEL`, `EMBEDDING_MODEL`,
`MODEL_CREDIT_RATES`). Providers, endpoints and keys stay in the env and are never stored or returned.

```json
{
  "askModel": "deepseek/deepseek-v4.1-flash-1017:floor",
  "routerModel": null,
  "embeddingModel": null,
  "creditRates": { "default": { "input": 0.3, "output": 1.2 }, "models": { "qwen/qwen3.7-flash": { "input": 0.1, "output": 0.4 } } }
}
```

`PUT` takes all four fields and answers like `GET`:

```json
{
  "stored": { "askModel": "…", "routerModel": null, "embeddingModel": null, "creditRates": { … } },
  "effective": { "askModel": "…", "routerModel": "…", "embeddingModel": "…", "creditRates": { … },
                 "providers": { "ask": "openai", "router": "openai", "embedding": "openai" } },
  "reindex": { "pendingJobs": 0 },
  "queued": { "reindex": 0, "placement": 0 }
}
```

`queued` is on `PUT` answers only. A new embedding model is first tried with one call: it must work and return
2560-dimension vectors. Then every document with chunks from another embedding model is re-indexed and the
placement data rebuilt; a new router model rebuilds the placement data. Until a document is re-indexed, vector search
skips its old chunks (full-text search still finds it). This work is charged to nobody and is never held at a
workspace's indexing limit; `reindex.pendingJobs` counts what is left. Every process picks up a change within 30
seconds (the one that handled the `PUT` at once). Refused, with nothing saved: `422 invalid_model_settings` with `field`
(`creditRates`, `askModel`, `routerModel`, `embeddingModel`) and a `message` — a bad rate table, a model for a role
whose provider is `deterministic`, or an embedding model that failed the trial call.

### `/internal/v1/partners/:key/credentials`

The credentials of the partner API (`docs/partner-api.md`); feature `partner_credentials`. `:key` is the partner's key, 2 to
40 of `a-z`, `0-9` and `-`. The server command `pnpm partner` does the same (`docs/operations.md`, "Partner accounts").

| Call | Answer |
|---|---|
| `GET …/credentials` | `{ "credentials": [ … ] }`, newest first, revoked ones included. Empty when there is no such partner yet |
| `POST …/credentials` with `{ "name": "Acme" }` | `201 { "credential": { … }, "token": "lwptr_…" }`. Makes the partner if there is none; an existing one keeps its name |
| `DELETE …/credentials/:id` | `200`, the credential with `revokedAt`. It stops at once; repeating it changes nothing |

```json
{ "id": "…", "prefix": "Ab3dE6gH", "createdAt": "2026-12-25T10:00:00.000Z", "lastUsedAt": null, "revokedAt": null }
```

`token` is in that one answer and stored nowhere: only its hash is kept. Each `POST` makes another credential, so after a
lost answer, list them and revoke the one nobody received. **A credential can make keys that read and change that
partner's workspaces, so with these calls a control-plane token can reach them too.** Guard it accordingly.

### `GET /internal/v1/usage?period=<YYYY-MM-DD>&after=<id>&limit=<n>`

Usage for every workspace, paged like `/tenants`. Without `period`, each workspace's current period. With `period`,
the period containing that date for each workspace.

```json
{
  "usage": [
    {
      "tenantId": "6f1c…",
      "period": "2026-11-01", "periodEnd": "2026-12-01T00:00:00.000Z",
      "creditsUsed": 1650.125, "indexCreditsUsed": 812.5, "creditsTopup": 0,
      "storageBytes": 52428800, "seats": 4, "state": "warn", "indexHeld": false
    }
  ],
  "next": null
}
```

## Error codes

| Status | Code | When |
|---|---|---|
| 400 | `validation_failed` | A body or query that does not match its schema. |
| 401 | `unauthenticated` | No `Authorization: Bearer`, or a token not in `CONTROL_PLANE_TOKENS`. |
| 403 | `forbidden` | The caller's address (see `CONTROL_PLANE_TRUST_PROXY`) is not in `CONTROL_PLANE_ALLOWED_IPS` (checked first). |
| 409 | `already_set_up` | `POST /bootstrap` once someone can sign in, or for another email. |
| 404 | `tenant_not_found` | Unknown workspace (or, for writes, a deleted one). |
| 404 | `not_found` | The partner has no such credential. |
| 422 | `invalid_model_settings` | Model settings that cannot be used; `field` names which. |
| 404 | (as any unknown path) | Any `/internal/` path while `CONTROL_PLANE_TOKENS` is unset. |

What members see when a limit is reached: `credits_exhausted` (429, with `Retry-After`, `resetsAt` and, with
`BILLING_URL`, `billingUrl`), `seat_limit_reached` (409) and `storage_limit_reached` (413). Creating a workspace past the defaults'
`maxFreePerOwner`: `free_workspace_limit` (409, with `billingUrl` when `BILLING_URL` is set). While suspended: `workspace_suspended` (423, with
`manageUrl` for owners and admins).
