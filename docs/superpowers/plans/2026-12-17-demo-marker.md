# Demo Marker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mark demo workspaces with `tenants.demo_seeded_at` instead of `plan = 'demo'`, and purge or reset only when it cannot destroy a customer's own work.

**Architecture:** A hand-written migration adds the column, backfills it, and recreates `wipe_demo_workspace` with two SQL guard helpers. The api (demo seed, limits push, delete, demo status) reads the column and the helpers; the web Workspace settings page reads a new `purgeOnDelete` flag.

**Tech Stack:** TypeScript, Fastify, Drizzle, Postgres (PGlite in tests), React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-demo-marker-design.md`

## Global Constraints

- `plan = 'demo'` is never written by Kinote again; the internal API still refuses `plan: 'demo'` (400).
- Own content = a `documents` or `versions` row of the tenant with `created_at > demo_seeded_at`.
- Paid = a `tenant_defaults` row exists and `tenants.plan <> tenant_defaults.plan`.
- Error code `demo_reset_paid_plan`, 409, sentence: "This workspace is on a paid plan, so it cannot be reset: that would delete its pages for good."

## Review Focus

- A demo workspace with a page added after seeding is deleted → soft delete, its pages still in the database (Task 2 test).
- A paid demo workspace is deleted → soft delete, even with nothing added (Task 2 test).
- `purge_demo_workspace` called directly on a workspace with own content → raises (Task 1 test).
- The control plane pushes a plan onto a demo workspace → the label changes and it stays a demo workspace (Task 2 test).
- A Free owner's workspace that holds the demo still counts toward the Free cap (Task 2 test).

---

### Task 1: Column, backfill and guarded wipe (db)

**Files:**
- Create: `packages/db/migrations/0054_demo_marker.sql`
- Modify: `packages/db/migrations/meta/_journal.json` (idx 54, tag `0054_demo_marker`, when `1796100000000`)
- Modify: `packages/db/src/schema/foundations.ts` (`tenants.demoSeededAt: timestamp('demo_seeded_at', { withTimezone: true })`)
- Test: `apps/api/test/demo.test.ts`

**Interfaces:**
- Produces: SQL `public.demo_own_content(p_tenant uuid) RETURNS boolean`, `public.demo_on_paid_plan(p_tenant uuid) RETURNS boolean` (STABLE, EXECUTE granted to `kinote_app`); `wipe_demo_workspace` raises `not a demo workspace` / `on a paid plan` / `has content of its own` (purge only).

- [ ] **Step 1: Failing tests.** Change the file's `demoWorld(plan)` helper to `demoWorld()` setting `demoSeededAt: new Date()` (plan untouched). Add:
  - `purge refuses a demo workspace with a page added since the demo went in`: demoWorld, set `demo_seeded_at` to 1 minute ago, add a page, `purge_demo_workspace` rejects.
  - `reset and purge refuse a demo workspace on a paid plan`: insert `tenant_defaults` plan `free`, set tenant plan `team`; both reject.
  - Existing reset/purge tests pass with the new helper (reset keeps `demoSeededAt` non-null; drop the `plan: 'demo'` from its expected object, assert `demoSeeded: true`).
- [ ] **Step 2: Run** `pnpm vitest run apps/api/test/demo.test.ts` — Expected: FAIL (no column).
- [ ] **Step 3: Migration.** Add column; backfill as the spec says; `CREATE OR REPLACE` the two helpers and `wipe_demo_workspace` (copy of 0036's body with the new checks); grants. Schema column.
- [ ] **Step 4: Run** the test file — Expected: the new SQL tests PASS (api-level tests in Task 2 may still fail).
- [ ] **Step 5: Commit** `feat(db): demo marker column and a guarded wipe`.

### Task 2: Api and web read the marker

**Files:**
- Modify: `apps/api/src/routes/demoSeed.ts` (mark start and end; `isDemo` from the column; status `canReset` false when paid; `purgeOnDelete`)
- Modify: `apps/api/src/routes/internal.ts` (plan = pushed plan)
- Modify: `apps/api/src/routes/admin.ts` (`deleteWorkspace`: purge only when demo and both helpers say false)
- Modify: `packages/contracts/src/index.ts` (`DemoSeedStatusSchema.purgeOnDelete: z.boolean()`), `packages/contracts/src/errors.ts` (`demo_reset_paid_plan`, 409, sentence)
- Modify: `apps/web/src/routes/admin/workspace.tsx` (wording from `purgeOnDelete`)
- Test: `apps/api/test/demo.test.ts`, `apps/api/test/internalApi.test.ts`, `apps/api/test/defaultLimits.test.ts`

**Interfaces:**
- Consumes: Task 1 column and SQL helpers.
- Produces: `GET /api/v1/demo-seed` → `{ state, canSeed, canReset, purgeOnDelete, error? }`; `POST /api/v1/demo-seed/reset` on paid → 409 `demo_reset_paid_plan`.

- [ ] **Step 1: Failing tests.**
  - demo.test `deleting a demo workspace with a page added since keeps it, hidden`: DELETE → 204; tenant row has `deletedAt`, its pages remain; status before delete had `purgeOnDelete: false`.
  - demo.test `deleting a paid demo workspace keeps it, hidden`.
  - demo.test `a paid demo workspace cannot be reset`: POST reset → 409 `demo_reset_paid_plan`; status `canReset: false`.
  - demo.test existing purge test also asserts status `purgeOnDelete: true` first; existing status deepEquals gain `purgeOnDelete`.
  - internalApi: replace `nor relabel a demo workspace` test with `the control plane cannot make a workspace a demo one; a pushed plan relabels a demo workspace, which stays a demo`.
  - defaultLimits `a workspace holding the demo still counts toward the Free cap`.
- [ ] **Step 2: Run** `pnpm vitest run apps/api/test/demo.test.ts apps/api/test/internalApi.test.ts apps/api/test/defaultLimits.test.ts` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the files above; `DEMO_PLAN` and every `plan === 'demo'` read go.
- [ ] **Step 4: Run** the three files, then `pnpm test` and `pnpm typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): the demo marker is its own column; delete and reset cannot destroy a paid or used workspace`.
