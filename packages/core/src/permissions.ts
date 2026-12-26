import { and, eq } from 'drizzle-orm';
import { spaces, spaceGrants, groupMembers } from '@kinote/db';
import type { DbTransaction, DocumentRow } from '@kinote/db';
import { AppError, type ErrorCode } from '@kinote/contracts';

const ROLE_RANK = { viewer: 1, editor: 2, reviewer: 3, admin: 4 } as const;
export type SpaceRole = keyof typeof ROLE_RANK;

export interface Actor {
  tenantId: string;
  principalType: 'user' | 'agent';
  principalId: string;
  tenantRole?: 'owner' | 'admin' | 'member' | 'viewer';
  /**
   * Set only for agents: the user who owns the agent (`agents.created_by`) and their tenant role now.
   * An agent never reaches more than its owner can.
   */
  owner?: { userId: string; tenantRole: 'owner' | 'admin' | 'member' | 'viewer' };
  /** A person a partner let into its client's workspace. They have no Inbox: the partner's key could not read it. */
  partnerPerson?: true;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertValidUuid(id: string, notFoundError: ErrorCode = 'document_not_found') {
  if (!UUID_REGEX.test(id)) {
    throw new AppError(notFoundError);
  }
}

export type SpaceRow = typeof spaces.$inferSelect;

export interface SpaceAccess {
  space: SpaceRow;
  effectiveRole: SpaceRole;
}

export interface SpaceRoleOptions {
  /**
   * Lets a tenant owner/admin act above `viewer` on an archived space (the
   * space archive/restore routes). Without it such a request is 409
   * `space_archived`. Never makes an archived space visible to a non-admin.
   */
  allowArchived?: boolean;
  /**
   * `'share'` reads the space row `FOR SHARE`, BEFORE the archived-state
   * decision. For writers that put a live document into a space (create, move
   * target, restore): `archiveSpace` locks the same row `FOR UPDATE` and then
   * checks the space holds no live document, so a writer that has not yet
   * committed either blocks the archive or, if the archive committed first,
   * is blocked here and (READ COMMITTED re-reads the updated row) answers 409
   * `space_archived` / 404 instead of leaving a live page in an archived space.
   *
   * Lock order: document row (`lockPage`) first, then this space lock.
   * `archiveSpace` takes only the space lock and reads documents without
   * locking them, so no cycle exists. A writer's later INSERT/UPDATE of a
   * document takes KEY SHARE on the space row through the foreign key, which
   * is compatible with this FOR SHARE.
   */
  lock?: 'share';
}

export interface DocumentRoleOptions extends SpaceRoleOptions {
  /** The 404 code answered when the actor may not see the document (default `document_not_found`). */
  notFound?: ErrorCode;
}

/**
 * The owner of an agent as a user actor (their tenant role now), or null for an actor without an
 * owner. Space access and readable spaces for an agent are bounded by this actor's.
 */
export function ownerActorOf(actor: Actor): Actor | null {
  if (!actor.owner) return null;
  return {
    tenantId: actor.tenantId,
    principalType: 'user',
    principalId: actor.owner.userId,
    tenantRole: actor.owner.tenantRole,
  };
}

/** True for a user who is a tenant owner or admin (they act as space admins everywhere). */
export function isTenantAdmin(actor: Actor): boolean {
  return (
    actor.principalType === 'user' &&
    (actor.tenantRole === 'owner' || actor.tenantRole === 'admin')
  );
}

/**
 * Loads the space and the actor's effective role in it, or throws 404
 * `space_not_found` when the actor cannot read it (another tenant, unknown,
 * no grant, or archived for a non-admin). Does not compare against a
 * minimum role: see `checkMinimumRole`.
 */
async function resolveSpaceAccess(
  tx: DbTransaction,
  actor: Actor,
  spaceId: string,
  opts: SpaceRoleOptions = {}
): Promise<SpaceAccess> {
  assertValidUuid(spaceId, 'space_not_found');

  // Always filter on tenant_id explicitly in addition to RLS
  const spaceQuery = tx
    .select()
    .from(spaces)
    .where(and(eq(spaces.tenantId, actor.tenantId), eq(spaces.id, spaceId)));
  const [space] = opts.lock === 'share' ? await spaceQuery.for('share') : await spaceQuery;

  if (!space) {
    throw new AppError('space_not_found');
  }

  const tenantAdmin = isTenantAdmin(actor);

  // An archived space is invisible to everyone but tenant owners and admins.
  if (space.archivedAt && !tenantAdmin) {
    throw new AppError('space_not_found');
  }

  let effectiveRole: SpaceRole | null = null;

  // Tenant owners and admins act as space admins everywhere
  if (tenantAdmin) {
    effectiveRole = 'admin';
  } else if (space.kind === 'inbox' && !actor.partnerPerson) {
    // Every tenant member and agent may use the Inbox. Item-level visibility
    // (creator or tenant admin only) is applied by `requireDocumentRole` and
    // in search via `chunks.inbox_owner`.
    effectiveRole = 'editor';
  } else {
    const groupsForActor = await tx
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.tenantId, actor.tenantId),
          eq(groupMembers.principalType, actor.principalType),
          eq(groupMembers.principalId, actor.principalId)
        )
      );

    const groupIds = groupsForActor.map((g) => g.groupId);
    const grants = await tx
      .select()
      .from(spaceGrants)
      .where(and(eq(spaceGrants.tenantId, actor.tenantId), eq(spaceGrants.spaceId, spaceId)));

    for (const grant of grants) {
      const matchesDirect =
        grant.principalType === actor.principalType && grant.principalId === actor.principalId;
      const matchesGroup = grant.principalType === 'group' && groupIds.includes(grant.principalId);

      if (matchesDirect || matchesGroup) {
        const candidate = grant.role as SpaceRole;
        if (!effectiveRole || ROLE_RANK[candidate] > ROLE_RANK[effectiveRole]) {
          effectiveRole = candidate;
        }
      }
    }
  }

  // Unreadable spaces return 404, never 403
  if (!effectiveRole) {
    throw new AppError('space_not_found');
  }

  // A user whose tenant role is `viewer` is read-only in every space, the
  // Inbox included, whatever their grants say (a grant of editor to such a
  // user is accepted and capped here). Agents have no tenant role.
  if (actor.principalType === 'user' && actor.tenantRole === 'viewer') {
    effectiveRole = 'viewer';
  }

  // Agents can hold viewer or editor, never reviewer or admin (S4)
  if (actor.principalType === 'agent' && ROLE_RANK[effectiveRole] > ROLE_RANK.editor) {
    effectiveRole = 'editor';
  }

  // An agent never reaches more than its owner can now: space_not_found when the owner cannot read
  // the space, else the lower of the two roles. The row is already locked above; never lock twice.
  const ownerActor = ownerActorOf(actor);
  if (ownerActor) {
    const ownerAccess = await resolveSpaceAccess(tx, ownerActor, spaceId, {
      ...(opts.allowArchived !== undefined ? { allowArchived: opts.allowArchived } : {}),
    });
    if (ROLE_RANK[ownerAccess.effectiveRole] < ROLE_RANK[effectiveRole]) {
      effectiveRole = ownerAccess.effectiveRole;
    }
  }

  return { space, effectiveRole };
}

/**
 * The minimum-role half of the gate, for a space the actor can read: an
 * archived space accepts only reads (409 `space_archived` unless
 * `allowArchived`), and a role below the minimum is 403 `forbidden`.
 */
function checkMinimumRole(access: SpaceAccess, minimumRole: SpaceRole, opts: SpaceRoleOptions) {
  if (
    access.space.archivedAt &&
    ROLE_RANK[minimumRole] > ROLE_RANK.viewer &&
    !opts.allowArchived
  ) {
    throw new AppError('space_archived', 'Space is archived.');
  }

  // Readable space but insufficient role returns 403 forbidden
  if (ROLE_RANK[access.effectiveRole] < ROLE_RANK[minimumRole]) {
    throw new AppError('forbidden', 'You do not have permission to perform this action.');
  }
}

/**
 * The permission gate for space-level operations. 404 `space_not_found` when
 * the actor cannot read the space (never 403); 409 `space_archived` for a
 * change to an archived space; 403 `forbidden` when the role is too low.
 * Document-level operations use `requireDocumentRole` instead.
 */
export async function requireSpaceRole(
  tx: DbTransaction,
  actor: Actor,
  spaceId: string,
  minimumRole: SpaceRole,
  opts: SpaceRoleOptions = {}
): Promise<SpaceAccess> {
  const access = await resolveSpaceAccess(tx, actor, spaceId, opts);
  checkMinimumRole(access, minimumRole, opts);
  return access;
}

/**
 * The permission gate for one document: the space gate plus the Inbox's
 * per-item rule (the one written exception to "access belongs to the space"):
 * an Inbox document is visible only to its creator and to tenant owners and
 * admins. Anything the actor cannot see answers `opts.notFound` (404), also
 * when the space itself is unreadable, so a document's existence never leaks
 * through a different code; only then are the archive (409) and role (403)
 * checks applied.
 */
export async function requireDocumentRole(
  tx: DbTransaction,
  actor: Actor,
  doc: Pick<DocumentRow, 'id' | 'spaceId' | 'createdByType' | 'createdBy'>,
  minimumRole: SpaceRole,
  opts: DocumentRoleOptions = {}
): Promise<SpaceAccess> {
  const notFound = opts.notFound ?? 'document_not_found';

  let access: SpaceAccess;
  try {
    access = await resolveSpaceAccess(tx, actor, doc.spaceId, opts);
  } catch (err) {
    if (err instanceof AppError && err.code === 'space_not_found') {
      throw new AppError(notFound);
    }
    throw err;
  }

  if (access.space.kind === 'inbox' && !isTenantAdmin(actor)) {
    const isCreator =
      doc.createdByType === actor.principalType && doc.createdBy === actor.principalId;
    if (!isCreator) {
      throw new AppError(notFound);
    }
  }

  checkMinimumRole(access, minimumRole, opts);
  return access;
}

/**
 * The spaces the actor may read (the Inbox included) and the Inbox's id. For an agent, only the
 * spaces its owner can also read now.
 */
export async function getReadableSpaceIds(
  tx: DbTransaction,
  actor: Actor
): Promise<{ readableSpaceIds: string[]; inboxSpaceId: string }> {
  const own = await readableSpaceIdsOf(tx, actor);
  const ownerActor = ownerActorOf(actor);
  if (!ownerActor) return own;
  const ownerReadable = new Set((await readableSpaceIdsOf(tx, ownerActor)).readableSpaceIds);
  return {
    readableSpaceIds: own.readableSpaceIds.filter((id) => ownerReadable.has(id)),
    inboxSpaceId: own.inboxSpaceId,
  };
}

async function readableSpaceIdsOf(
  tx: DbTransaction,
  actor: Actor
): Promise<{ readableSpaceIds: string[]; inboxSpaceId: string }> {
  const allSpaces = await tx
    .select()
    .from(spaces)
    .where(eq(spaces.tenantId, actor.tenantId));

  const inboxSpace = allSpaces.find((s) => s.kind === 'inbox');
  const inboxSpaceId = inboxSpace?.id ?? '00000000-0000-0000-0000-000000000000';

  if (isTenantAdmin(actor)) {
    return {
      readableSpaceIds: allSpaces.filter((s) => !s.archivedAt).map((s) => s.id),
      inboxSpaceId,
    };
  }

  const groupsForActor = await tx
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(
      and(
        eq(groupMembers.tenantId, actor.tenantId),
        eq(groupMembers.principalType, actor.principalType),
        eq(groupMembers.principalId, actor.principalId)
      )
    );
  const groupIds = groupsForActor.map((g) => g.groupId);

  const allGrants = await tx
    .select()
    .from(spaceGrants)
    .where(eq(spaceGrants.tenantId, actor.tenantId));

  const readable = new Set<string>();
  if (inboxSpace && !actor.partnerPerson) readable.add(inboxSpace.id);

  for (const grant of allGrants) {
    const matchesDirect =
      grant.principalType === actor.principalType && grant.principalId === actor.principalId;
    const matchesGroup = grant.principalType === 'group' && groupIds.includes(grant.principalId);
    if (matchesDirect || matchesGroup) {
      readable.add(grant.spaceId);
    }
  }

  return {
    readableSpaceIds: allSpaces
      .filter((s) => !s.archivedAt && readable.has(s.id))
      .map((s) => s.id),
    inboxSpaceId,
  };
}
