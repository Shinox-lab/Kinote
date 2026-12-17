# Reset spares pages added since the demo; the seed works with mail on

17 Dec 2026 · short design (approved in conversation: option A)

## Intent

Bug report, workspace zz-protection-test: a page created after the demo content went in was deleted for good by
Reset. Reset was left able to wipe work on Free (2026-12-17-demo-marker-design.md, non-goal). Its purpose is to throw
away what was done while trying the demo, not pages someone wrote. Separately, the seed fails on every server with mail
configured: the demo colleagues' accounts are created unconfirmed, and accepting an invitation requires a confirmed
email when mail is on.

## Goals / non-goals / anti-goals

- Goal: reset is refused (409 `demo_reset_own_pages`) while the workspace holds a page or file created after
  `demo_seeded_at` that is not deleted (archived). Edits to the demo's own pages may still be thrown away.
- Goal: the demo card says why reset is unavailable (own pages, or a paid plan) instead of the button vanishing.
- Goal: the seed completes with mail configured.
- Non-goal: changing delete (already soft-deletes a workspace with own content).
- Anti-goal: a reset that deletes a live page someone created.

## Approaches

1. **(picked, A)** Refuse reset when new documents exist; demo-page edits still reset.
2. (B) Refuse on any change, edits included — reset becomes useless after trying the demo.
3. (C) Keep wiping with a stronger confirmation — still destroys real work.

## Design

- **SQL (migration 0055):** `public.demo_own_documents(uuid) RETURNS boolean`: a `documents` row of the tenant with
  `created_at > demo_seeded_at` and `archived_at IS NULL`. `wipe_demo_workspace` raises `has pages of its own` on a
  reset when it is true (the purge check is unchanged).
- **Api:** `demoGuard` gains `ownDocs`. Status: `canReset` false when paid or ownDocs; new optional `resetRefusal`
  (`demo_reset_paid_plan` | `demo_reset_own_pages`) on a demo workspace that cannot be reset. Reset start throws the
  same codes.
- **Web:** the demo card shows the refusal's sentence instead of the reset button.
- **Seed:** demo colleagues are created with `email_verified_at` set: synthetic `@demo.example` accounts with no
  password, which cannot sign in.

## Left to the builder

Sentence wording; test placement.
