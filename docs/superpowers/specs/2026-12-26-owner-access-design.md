# Owner access and the Website space

A partner's dashboard lets its client's people into that client's workspace, without a Kinote account or password. How to
use it is in `docs/partner-api.md`; this note is about why it works that way.

## Decisions

- **A login made for this client, never one matched by email.** A partner states who a person is and Kinote cannot check
  it. Matching an address would let a partner open an existing person's account and every workspace in it. So each person
  is a user of their own, known by the partner's `person_ref` within one account.
- **The secret is after the `#`.** Browsers do not send that part, so it is in no server or proxy log, nor in a `Referer`.
  The page takes it out of the address bar, then exchanges it. Only its hash is stored.
- **60 seconds, one use; the session 12 hours, not renewed by use.** The partner's own sign-in decides who may come back,
  so nobody stays in for weeks after the partner stopped them there and forgot to say so.
- **A list of what they may call, not of what they may not.** A route added later is closed to them until someone decides
  otherwise. A test compares the list with every registered route. The screens hide the same things, but the server is
  what refuses.
- **The link's exchange locks the account row first,** as every partner call does. A suspend or a removal at the same
  moment waits for it, and then ends the session it made.
- **Website is a space, not a lock.** Roles already say who reads and who writes, and search, export and the editor already
  respect them. A lock on pages would have been a second rule to check in each of those places.
- **The folder pages are fixed for people, not for the key.** Programs find them by id, so a renamed or deleted one breaks
  the partner's sync. In the live editor a person's new title is put back when the page is stored.
- **No Capture and no Inbox for them.** Capture files text where it thinks best, or in the Inbox, which the partner's key
  cannot read. What they wrote would then be missing from the partner's copy.

- **Internal is a third space, made with the account.** It gives the client's people a place the partner's program cannot
  read. The key simply has no role there, so every tool, search and the changes feed leave it out by the rule they
  already follow. Letting people make spaces instead would need an admin role, which also opens members and keys.
- **The partner is not told Internal's id.** Its program can do nothing with it. Kinote's own screens learn which space it
  is (`internal` on a space), so a file dropped on Home never lands there unnoticed.

## A login of their own

- **The partner says who may have one,** with each link it asks for. Kinote does not know who owns the client.
- **The address is confirmed with the password, not only by opening the link.** The person chooses the password where they
  are signed in, and the link asks for it. A link that let its reader choose one would let in whoever has the inbox of an
  address typed wrong.
- **What they asked for waits in `partner_people`** and reaches the user row only when confirmed. Until then the user has no
  password and no real address, so forgotten-password emails and sign-in know nothing of it.
- **It is the same user,** so what they may call, see and write is decided as before, by who they are and not by how they
  signed in.
- **Every session given for a password is made in one place** (`openPasswordSession`), holding the account's row. A suspend,
  a removal or taking the login away at that moment waits, and then ends the session.
- **Taking it away erases it:** the address, the password, its sessions and its reset links. The address is then free for an
  ordinary Kinote account.
- **They take no seat.** Seats used to leave them out for having no password; now for being a partner's person.

## Accounts opened before

Migration 0066 gives each one its Website space and moves the `website` page and all under it, keeping every id. The
key can now read one more space, so a cursor of `kinote_changes` made before answers `cursor_expired` once.

Migration 0067 gives each one its Internal space and lets in the people the partner had let in, never a key. What the key
can read stays the same, so cursors go on working.

## Not included

Releasing a client from its partner, with an email and a password of their own.
