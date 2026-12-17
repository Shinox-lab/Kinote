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

- **Which pages are the demo's (migration 0055):** a flag, `documents.demo`, set on each page or file the seed makes
  as it makes it. Time can't tell: a page written while a seed or reset runs (up to ~6 min) predates its end mark. A
  seed only starts in an empty workspace, so any unflagged document is someone's own. Backfill: documents created no
  later than an existing demo workspace's marker are flagged.
- **SQL:** `public.demo_own_documents(uuid)`: a live (not archived) unflagged document. `demo_own_content` (purge)
  becomes: any unflagged document, archived included, or a version after the marker. `wipe_demo_workspace` locks the
  tenant row first (waits for in-flight page inserts, blocks new ones) and raises `has pages of its own` on a reset
  when `demo_own_documents` is true. The marker uses the database's clock.
- **Api:** `demoGuard` gains `ownDocs`. Status: `canReset` false when paid or ownDocs; new optional `resetRefusal`
  (`demo_reset_paid_plan` | `demo_reset_own_pages`) on a demo workspace that cannot be reset. Reset start throws the
  same codes.
- **Web:** the demo card shows the refusal's sentence instead of the reset button.
- **Seed:** demo colleagues are created with `email_verified_at` set: synthetic `@demo.example` accounts with no
  password, which cannot sign in.

- **Not protected by reset (option A's scope):** comments, connectors, agents, captures waiting in Needs a home, and
  empty spaces made since; deleted pages in the trash (the refusal says a reset empties it).

## Left to the builder

Sentence wording; test placement.

## Added: seats and what a reset keeps

- **The demo's colleagues take no seat.** The demo needs four members (the owner plus Tomás, Mei and Jonah); on
  Free's three seats it stopped at Jonah's invitation (`seat_limit_reached`). `countSeats` now leaves out members
  with an `@demo.example` address and no password, the same test the reset uses to remove them. Nobody can sign in
  as them, so they are not people the plan should charge for.
- **A reset keeps the workspace's account** (migration 0056): plan limits, credits used and bought this period and
  their record, billing state and audit log. Before, a reset deleted every table with a `tenant_id` except members
  and spaces, which left a Free workspace with no limits and its usage at zero. The storage counter still goes with
  the files. A purge still deletes everything.
