# Demo marker apart from the plan, and a purge guard

17 Dec 2026 · short design (approved in conversation)

## Intent

A workspace the demo content went into is marked `tenants.plan = 'demo'`. That label hides the real plan (the Usage
page says "Plan: demo" on a paying workspace, the control plane's drift check loops), lets an owner escape the Free
workspace cap (`count_owned_on_plan` counts plan = the Free key), and makes delete purge every row at once with no
recovery even when the workspace holds the customer's own pages. Before paid launch: keep the demo marker in its own
column and stop the instant purge from destroying real work.

## Goals / non-goals / anti-goals

- Goal: `tenants.demo_seeded_at` (timestamptz, null = not a demo workspace) is the marker; `plan` is only ever the
  pushed plan label.
- Goal: delete purges a demo workspace only when nothing was added since the demo content went in and it is not on a
  paid plan; otherwise it is soft-deleted like any workspace (data kept, hidden).
- Goal: reset is refused on a paid plan (409 `demo_reset_paid_plan`).
- Non-goal: changing reset on Free. Reset exists to throw away what was done while trying the demo; its confirmation
  already says so.
- Non-goal: changing the internal API's shape. `plan: 'demo'` stays refused from the control plane.
- Anti-goal: any path that purges or resets an ordinary workspace or a paid one.

## Approaches

1. **Marker column + guard in SQL and api (picked).** The wipe function itself checks the marker and the guard, so no
   caller can bypass it; the api uses the same SQL helpers to choose purge or soft delete.
2. Guard in the api only. Less SQL, but `purge_demo_workspace` stays callable on a workspace with real pages.
3. Turn the instant purge off entirely. Smallest, but leaves demo colleagues' accounts behind and does nothing for
   reset or the label.

## Design

- **Marker:** `demo_seeded_at` is set when a seed starts (so a run that stops half way can still be reset) and set
  again when the run ends, done or failed. "Own content" = a document or version created after `demo_seeded_at`.
- **Paid:** `tenant_defaults` exists and `tenants.plan` differs from its plan (the Free key). No defaults (self-hosted):
  never paid. Comped plans count as paid (more protection).
- **SQL:** `public.demo_own_content(uuid)` and `public.demo_on_paid_plan(uuid)` (both boolean). `wipe_demo_workspace`
  requires `demo_seeded_at IS NOT NULL`, refuses any wipe on a paid plan, and refuses a purge with own content.
- **Limits push:** `plan` = the pushed plan; no special case.
- **Delete:** demo and wipe allowed → purge (as now); otherwise the ordinary soft delete with its audit event.
- **Status (`GET /api/v1/demo-seed`):** `canReset` is false on a paid plan; new `purgeOnDelete` tells the Workspace
  settings page which delete wording to show.
- **Migration 0054:** add the column; for `plan = 'demo'` rows set `demo_seeded_at` to the latest document created by a
  demo colleague (an `@demo.example` user), else the earliest document, else now(); set `plan` to a label other than
  the default (Free) one (`standard`, or `unsynced` where the default is `standard`), so a paying workspace is treated
  as paid until the control plane re-pushes its real plan at the next sync. Recreate `wipe_demo_workspace`.
- **A failed run** marks the workspace again only if it had marked it: a reset whose wipe failed leaves the marker,
  so the work made since stays the workspace's own.

## Left to the builder

Error sentence wording; test placement (`apps/api/test/demo.test.ts`, `internalApi.test.ts`, `defaultLimits.test.ts`).
