import { z } from 'zod';

export * from './errors.js';
export * from './editor.js';
export * from './collections.js';
export * from './views.js';
export * from './drawings.js';
export * from './internal.js';
export * from './partner.js';
export * from './export.js';
export * from './contents.js';
import { ThumbnailStateSchema } from './contents.js';
import { CollectionSchema, FieldChangeSchema } from './collections.js';
import { MAX_DRAWING_ELEMENTS, isDrawingElement, type DrawingElement } from './drawings.js';

export const TenantRoleSchema = z.enum(['owner', 'admin', 'member', 'viewer']);
export type TenantRole = z.infer<typeof TenantRoleSchema>;

export const SpaceRoleSchema = z.enum(['viewer', 'editor', 'reviewer', 'admin']);
export type SpaceRole = z.infer<typeof SpaceRoleSchema>;

export const SpaceKindSchema = z.enum(['normal', 'inbox']);
export type SpaceKind = z.infer<typeof SpaceKindSchema>;

export const VersionStatusSchema = z.enum([
  'extracting',
  'pending_review',
  'indexing',
  'indexed',
  'superseded',
  'rejected',
  'withdrawn',
  'failed',
  'stored',
]);
export type VersionStatus = z.infer<typeof VersionStatusSchema>;

export const VersionReasonSchema = z.enum([
  'quiet',
  'submit',
  'agent',
  'restore',
  'upload',
  'source',
  'transcript',
  'capture',
]);
export type VersionReason = z.infer<typeof VersionReasonSchema>;

export const AuditEventTypeSchema = z.enum([
  'tenant.created',
  'export.started',
  'export.downloaded',
  'tenant.deleted',
  'limits.updated',
  'credits.topup',
  'billing.state_updated',
  'member.invited',
  'member.invitation_revoked',
  'member.role_changed',
  'member.joined',
  'member.removed',
  'member.left',
  'agent.created',
  'agent.updated',
  'agent.stopped',
  'agent.undone',
  'agent.edit',
  'agent.token_issued',
  'agent.token_revoked',
  'agent.tool_called',
  'mcp.tool_call',
  'mcp.link_fetch',
  'mcp.link_upload',
  'space.created',
  'space.settings_changed',
  'space.grant_changed',
  'space.archived',
  'space.restored',
  'page.created',
  'page.moved',
  'page.renamed',
  'page.width_changed',
  'page.archived',
  'page.restored',
  'page.withdrawn',
  'page.emptied',
  'collection.created',
  'collection.removed',
  'collection.field_added',
  'collection.field_changed',
  'collection.field_removed',
  'capture.created',
  'capture.routed',
  'capture.question_asked',
  'capture.answered',
  'capture.change_undone',
  'capture.change_moved',
  'capture.fact_placed',
  'capture.preview_applied',
  'capture.preview_cancelled',
  'capture.document_created',
  'capture.document_placed',
  'capture.document_moved',
  'comment.created',
  'comment.updated',
  'comment.deleted',
  'thread.resolved',
  'thread.reopened',
  'thread.deleted',
  'suggestion.accepted',
  'suggestion.declined',
  'review.decided_in_client',
  'version.created',
  'version.approved',
  'version.rejected',
  'version.indexed',
  'version.restored',
  'version.retried',
  'file.uploaded',
  'file.moved',
  'file.renamed',
  'file.extracted',
  'file.withdrawn',
  'file.archived',
  'file.restored',
  'document.purged',
  'source.created',
  'source.linked',
  'source.unlinked',
  'source.mapping_changed',
  'source.item_deleted',
  'source.updated',
  'source.token_issued',
  'source.token_revoked',
  'flag.raised',
  'flag.resolved',
  'export.created',
]);
export type AuditEventType = z.infer<typeof AuditEventTypeSchema>;

// --- Auth -------------------------------------------------------------------
// Request bodies are snake_case (none of these need it); reply bodies are camelCase.

const EmailSchema = z
  .string()
  .trim()
  .max(254)
  .email()
  .transform((email) => email.toLowerCase());

/**
 * Sign-up. With `invitation_token` (an invitation's accept token) the account
 * takes the invitation's email, whatever `email` says, and joins its workspace
 * in the same step; without one, `email` is required and the server's sign-up
 * mode must be open.
 */
export const SignUpRequestSchema = z
  .object({
    email: EmailSchema.optional(),
    name: z.string().trim().min(1).max(120),
    password: z.string().min(10).max(1024),
    invitation_token: z.string().max(512).optional(),
  })
  .refine((v) => v.email !== undefined || v.invitation_token !== undefined, {
    path: ['email'],
    message: 'Required',
  });

/**
 * Who may create an account here (SIGNUP_MODE, with `auto` resolved): anyone
 * (`open`), only someone holding an invitation (`invite`), or nobody (`closed`).
 */
export const SignUpModeSchema = z.enum(['open', 'invite', 'closed']);
export type SignUpMode = z.infer<typeof SignUpModeSchema>;
export const AuthConfigSchema = z.object({
  signUpMode: SignUpModeSchema,
  /** Whether the server sends email (SMTP): verification links and "Forgot your password?". */
  emailEnabled: z.boolean(),
});
export type AuthConfig = z.infer<typeof AuthConfigSchema>;

/**
 * Sign-up when the server sends email and no invitation was used: the answer is
 * the same whether the address is new or already has an account (it never says
 * which); the link to go on with arrives by email.
 */
export const SignUpPendingSchema = z.object({ checkEmail: z.literal(true) });
export type SignUpPending = z.infer<typeof SignUpPendingSchema>;

/**
 * Opening a verification link also takes the account's password, so the owner
 * of an inbox can't activate an account someone else registered with it.
 */
export const VerifyEmailRequestSchema = z.object({ token: z.string().max(512), password: z.string().min(1).max(1024) });
export type VerifyEmailRequest = z.input<typeof VerifyEmailRequestSchema>;
/** Someone a partner let in asks for a login of their own; the emailed link is confirmed with VerifyEmailRequestSchema. */
export const OwnLoginRequestSchema = z.object({ email: EmailSchema, password: z.string().min(10).max(1024) }).strict();
export type OwnLoginRequest = z.input<typeof OwnLoginRequestSchema>;
export const PasswordResetRequestSchema = z.object({ email: EmailSchema });
export const PasswordResetConfirmSchema = z.object({
  token: z.string().max(512),
  password: z.string().min(10).max(1024),
});
export const ChangePasswordRequestSchema = z.object({
  current_password: z.string().min(1).max(1024),
  new_password: z.string().min(10).max(1024),
});
/** PATCH /api/v1/me: a person's own name. */
export const UpdateMeRequestSchema = z.object({ name: z.string().trim().min(1).max(200) });
export type UpdateMeRequest = z.input<typeof UpdateMeRequestSchema>;
export type PasswordResetRequest = z.input<typeof PasswordResetRequestSchema>;
export type PasswordResetConfirm = z.input<typeof PasswordResetConfirmSchema>;
export type ChangePasswordRequest = z.input<typeof ChangePasswordRequestSchema>;

/** What an invitation link shows its holder before they sign up or sign in. */
export const InvitationPreviewRequestSchema = z.object({ token: z.string().max(512) });
export const InvitationPreviewSchema = z.object({ email: z.string(), tenantName: z.string() });
export type InvitationPreview = z.infer<typeof InvitationPreviewSchema>;

export const SignInRequestSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(1024),
});

export const AuthUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const SessionTokenSchema = z.object({
  token: z.string(),
  expiresAt: z.string().datetime(),
});

export const AuthResponseSchema = z.object({
  user: AuthUserSchema,
  session: SessionTokenSchema,
  /** The workspace an invitation sign-up joined. */
  joined: z
    .object({
      tenant: z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() }),
      role: TenantRoleSchema,
    })
    .optional(),
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const MeResponseSchema = z.object({
  user: AuthUserSchema,
  memberships: z.array(
    z.object({
      tenant: z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() }),
      role: TenantRoleSchema,
    })
  ),
  /** Let in by a partner: one workspace, and no plan, members or keys to see. */
  partnerSignIn: z.boolean(),
  /** For someone a partner let in who may have a login of their own: `offered` to set one up, or `set`. */
  ownLogin: z.enum(['offered', 'set']).optional(),
  /** The largest file this Kinote takes, so the console can say so before sending one. */
  maxUploadBytes: z.number().int(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;
/** Reply of PATCH /api/v1/me. */
export const UpdateMeResponseSchema = z.object({ user: AuthUserSchema });

/** Reply of sign-up and sign-in. */
export const SessionResponseSchema = AuthResponseSchema;
export type SessionResponse = AuthResponse;

// The owner is the signed-in user; it is never taken from the request body.
export const CreateTenantRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(80),
});

// --- Invitations --------------------------------------------------------------
// The invitee accepts with a token; the owner role is never invitable.
export const InviteMemberRequestSchema = z.object({
  email: EmailSchema,
  role: z.enum(['admin', 'member', 'viewer']),
  /** Also email the link to the invitee (only when the server sends email). */
  send_email: z.boolean().optional(),
});

export const AcceptInvitationRequestSchema = z.object({
  token: z.string().max(512),
});

export const InviteMemberResponseSchema = z.object({
  invitation: z.object({
    id: z.string().uuid(),
    email: z.string(),
    role: z.enum(['admin', 'member', 'viewer']),
    expiresAt: z.string().datetime(),
  }),
  acceptToken: z.string(),
  /**
   * Whether the link went out by email. False when it wasn't asked for, the
   * server sends no email, the workspace hit its hourly cap, or sending failed:
   * the admin sends the link themselves.
   */
  emailed: z.boolean(),
});
export type InviteMemberResponse = z.infer<typeof InviteMemberResponseSchema>;

/** An invitation nobody has accepted yet; `expired` ones stay listed until replaced or revoked. */
export const PendingInvitationSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  role: z.enum(['admin', 'member', 'viewer']),
  invitedByName: z.string().nullable(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  expired: z.boolean(),
});
export type PendingInvitation = z.infer<typeof PendingInvitationSchema>;
export const PendingInvitationListSchema = z.array(PendingInvitationSchema);

export const AcceptInvitationResponseSchema = z.object({
  tenant: z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() }),
  role: TenantRoleSchema,
});
export type AcceptInvitationResponse = z.infer<typeof AcceptInvitationResponseSchema>;

export const CreateSpaceRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(80),
  review_required: z.boolean().default(false),
  quiet_seconds: z.number().int().min(10).max(3600).default(120),
  human_protection_seconds: z.number().int().min(0).max(86400).default(300),
  allow_self_approval: z.boolean().default(false),
});

export const UpdateSpaceSettingsSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  review_required: z.boolean().optional(),
  quiet_seconds: z.number().int().min(10).max(3600).optional(),
  human_protection_seconds: z.number().int().min(0).max(86400).optional(),
  allow_self_approval: z.boolean().optional(),
});

export const UpsertSpaceGrantSchema = z.object({
  principal_type: z.enum(['user', 'agent', 'group']),
  principal_id: z.string().uuid(),
  role: SpaceRoleSchema,
});

// --- Members, groups and grants administration -----------------------------------
// Request bodies are snake_case; reply bodies are camelCase.

export const UpdateMemberRoleRequestSchema = z.object({
  role: TenantRoleSchema,
});

export const CreateGroupRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export const AddGroupMemberRequestSchema = z.object({
  principal_type: z.enum(['user', 'agent']),
  principal_id: z.string().uuid(),
});

export const MemberSchema = z.object({
  userId: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  role: TenantRoleSchema,
});
export type Member = z.infer<typeof MemberSchema>;

export const GroupSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  memberCount: z.number().int().min(0),
});
export type Group = z.infer<typeof GroupSchema>;

export const GrantSchema = z.object({
  principalType: z.enum(['user', 'agent', 'group']),
  principalId: z.string().uuid(),
  principalName: z.string(),
  role: SpaceRoleSchema,
});
export type Grant = z.infer<typeof GrantSchema>;

/** A space as the API publishes it (`createdBy` is the user who made it). Timestamps are ISO 8601 strings. */
export const SpaceSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  name: z.string(),
  slug: z.string(),
  kind: SpaceKindSchema,
  reviewRequired: z.boolean(),
  quietSeconds: z.number().int(),
  humanProtectionSeconds: z.number().int(),
  allowSelfApproval: z.boolean(),
  createdBy: z.string().uuid(),
  createdAt: z.string().datetime(),
  archivedAt: z.string().datetime().nullable(),
});
export type Space = z.infer<typeof SpaceSchema>;

/** Reply of GET and POST /api/v1/spaces, GET /api/v1/spaces/:id and POST .../archive: the space plus the asking actor's role in it. */
export const SpaceResponseSchema = SpaceSchema.extend({
  myRole: SpaceRoleSchema,
  /** True for the Internal space of a partner's client, which the partner's key cannot read; absent for every other. */
  internal: z.boolean().optional(),
});
export type SpaceResponse = z.infer<typeof SpaceResponseSchema>;

/** GET /api/v1/spaces: `archived=true` gives workspace admins the archived ones instead. */
export const SpaceListQuerySchema = z.object({ archived: z.enum(['true', 'false']).optional() });
/** Reply of GET /api/v1/spaces. */
export const SpaceListSchema = z.array(SpaceResponseSchema);

/** Reply of POST /api/v1/tenants: the new tenant, the creator's membership and the tenant's Inbox space. */
export const CreateTenantResponseSchema = z.object({
  tenant: z.object({ id: z.string().uuid(), name: z.string(), slug: z.string() }),
  membership: z.object({ role: TenantRoleSchema }),
  inboxSpace: SpaceSchema,
});
export type CreateTenantResponse = z.infer<typeof CreateTenantResponseSchema>;

/** Reply of GET /api/v1/members. */
export const MemberListSchema = z.array(MemberSchema);

/** Reply of GET /api/v1/groups. */
export const GroupListSchema = z.array(GroupSchema);

/** Reply of POST /api/v1/groups/:id/members. */
export const GroupMemberResponseSchema = z.object({
  groupId: z.string().uuid(),
  principalType: z.enum(['user', 'agent']),
  principalId: z.string().uuid(),
});
export type GroupMemberResponse = z.infer<typeof GroupMemberResponseSchema>;

/** One member of a group, as GET /api/v1/groups/:id/members lists them (by name). */
export const GroupMemberSchema = z.object({
  principalType: z.enum(['user', 'agent']),
  principalId: z.string().uuid(),
  name: z.string(),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;
export const GroupMemberListSchema = z.array(GroupMemberSchema);

/** Reply of GET /api/v1/spaces/:id/grants. */
export const GrantListSchema = z.array(GrantSchema);

/** Reply of POST /api/v1/spaces/:id/grants: the grant as stored (no principal name). */
export const UpsertGrantResponseSchema = z.object({
  spaceId: z.string().uuid(),
  principalType: z.enum(['user', 'agent', 'group']),
  principalId: z.string().uuid(),
  role: SpaceRoleSchema,
});
export type UpsertGrantResponse = z.infer<typeof UpsertGrantResponseSchema>;

export const CreatePageRequestSchema = z.object({
  space_id: z.string().uuid(),
  parent_id: z.string().uuid().nullable().default(null),
  title: z.string().trim().min(1).max(200),
  slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(120),
  markdown: z.string().default(''),
});

export const MovePageRequestSchema = z.object({
  target_space_id: z.string().uuid(),
  target_parent_id: z.string().uuid().nullable().default(null),
  position: z.string().default('a0'),
});

/**
 * Body of PATCH /api/v1/pages/:id and PATCH /api/v1/files/:id: the new
 * title of a document. Trimmed, never empty, at most 200 characters (the
 * same bound a new page's title has).
 */
export const UpdateTitleRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
});
export type UpdateTitleRequest = z.input<typeof UpdateTitleRequestSchema>;

/**
 * A page's emoji identity: exactly one grapheme after segmentation, at most
 * 16 UTF-16 units. The picker offers a curated set, but the API accepts any
 * single emoji so an older page is never lost. Null clears it.
 */
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const IconSchema = z
  .string()
  .max(16)
  .refine(
    (s) => [...graphemeSegmenter.segment(s)].length === 1 && /\p{Extended_Pictographic}/u.test(s),
    'a single emoji'
  );
export type Icon = z.infer<typeof IconSchema>;

/** How wide a page reads: the default column, a wider one, or the full width of the screen. */
export const PAGE_WIDTHS = ['default', 'wide', 'full'] as const;
export const PageWidthSchema = z.enum(PAGE_WIDTHS);
export type PageWidth = z.infer<typeof PageWidthSchema>;

/**
 * Body of PATCH /api/v1/pages/:id: a new title, a new icon (null clears), a
 * new width, or any of them together; at least one field is required. The
 * title follows the same bound as creation. A title change also updates the
 * live collab document.
 */
export const UpdatePageRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    icon: IconSchema.nullable().optional(),
    width: PageWidthSchema.optional(),
  })
  .refine((v) => v.title !== undefined || v.icon !== undefined || v.width !== undefined, 'title, icon or width is required');
export type UpdatePageRequest = z.input<typeof UpdatePageRequestSchema>;


export const RejectVersionRequestSchema = z.object({
  review_note: z.string().trim().min(1).max(300),
});

export const ApproveVersionRequestSchema = z.object({
  review_note: z.string().trim().max(300).optional(),
});

/**
 * A version without its heavy columns (markdown, blocks, Yjs snapshot), as
 * GET /api/v1/pages/:id lists them. Timestamps are ISO 8601 strings.
 */
export const VersionSummarySchema = z.object({
  id: z.string().uuid(),
  number: z.number().int(),
  status: VersionStatusSchema,
  reason: VersionReasonSchema,
  createdByType: z.enum(['user', 'agent', 'connector']),
  createdBy: z.string(),
  createdAt: z.string(),
  reviewedBy: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  reviewNote: z.string().nullable(),
  indexedAt: z.string().nullable(),
  error: z.string().nullable(),
});
export type VersionSummary = z.infer<typeof VersionSummarySchema>;

/** A principal that contributed to a version, with the name shown in history. */
export const VersionContributorSchema = z.object({
  type: z.enum(['user', 'agent']),
  id: z.string().uuid(),
  name: z.string(),
  isAgent: z.boolean(),
});
export type VersionContributor = z.infer<typeof VersionContributorSchema>;

/** Reply of POST /api/v1/pages: the new page, without its content or any heavy column. */
export const PageSummarySchema = z.object({
  id: z.string().uuid(),
  spaceId: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  title: z.string(),
  slug: z.string(),
  icon: z.string().nullable(),
});
export type PageSummary = z.infer<typeof PageSummarySchema>;

/**
 * The document row of a page after a lifecycle change (move, archive,
 * restore, withdraw). `indexedVersionId` is null once nothing is indexed.
 */
export const DocumentSummarySchema = z.object({
  id: z.string().uuid(),
  spaceId: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  position: z.string(),
  title: z.string(),
  icon: z.string().nullable(),
  archivedAt: z.string().datetime().nullable(),
  indexedVersionId: z.string().uuid().nullable(),
});
export type DocumentSummary = z.infer<typeof DocumentSummarySchema>;

/** The last actor recorded for a block (`block_activity`). */
export const BlockActivitySchema = z.object({
  blockId: z.string(),
  actorType: z.enum(['user', 'agent']),
  actorId: z.string().uuid(),
  changedAt: z.string().datetime(),
});
export type BlockActivity = z.infer<typeof BlockActivitySchema>;

/**
 * Reply of GET /api/v1/pages/:id: the page as last stored by collab (title,
 * live markdown and BlockNote blocks), its badge and its versions (newest
 * first, as summaries).
 */
export const PageDetailsSchema = z.object({
  id: z.string().uuid(),
  spaceId: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  title: z.string(),
  slug: z.string(),
  icon: z.string().nullable(),
  badge: z.string(),
  liveMarkdown: z.string(),
  // BlockNote blocks: every one has an id and a type; the rest (props, content, children) passes through.
  liveBlocks: z.array(z.object({ id: z.string(), type: z.string() }).passthrough()),
  liveChangedSinceSnapshot: z.boolean(),
  agentChangedAt: z.string().datetime().nullable(),
  width: PageWidthSchema,
  archivedAt: z.string().datetime().nullable(),
  latestVersion: VersionSummarySchema.nullable(),
  /** Who approved or turned down the latest version; null for readers, and while nobody has. */
  reviewedByName: z.string().nullable(),
  indexedVersion: VersionSummarySchema.nullable(),
  versions: z.array(VersionSummarySchema),
  blockActivity: z.array(BlockActivitySchema),
  /** The page's own collection, when it is one, and the collection it is a row of. */
  collection: CollectionSchema.nullable(),
  rowOf: CollectionSchema.nullable(),
  /** One of a partner account's folders: people cannot rename, move or delete it. */
  fixed: z.boolean(),
});
export type PageDetails = z.infer<typeof PageDetailsSchema>;

/** Query of GET /api/v1/reviews: an optional space to narrow the queue to (validated by the handler: a bad id is 404 `space_not_found`). */
export const ReviewQuerySchema = z.object({
  space_id: z.string().optional(),
  /** Only what this agent caused: versions it wrote, versions its captures made, its suggestions. */
  agent: z.string().optional(),
});

/**
 * One entry of the review queue: a `pending_review` version (summary only: no
 * markdown, blocks or Yjs bytes), its document and space, who contributed, and
 * whether the asking actor may approve it (the same rule approve enforces).
 */
export const SuggestionSummarySchema = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  kind: z.enum(['remove', 'replace', 'insert', 'set_field', 'archive']),
  blockId: z.string().nullable(),
  afterBlockId: z.string().nullable(),
  proposedMarkdown: z.string().nullable(),
  /** The field change a `set_field` suggestion proposes; null for block suggestions. */
  field: FieldChangeSchema.nullable(),
  reason: z.string(),
  blockedBy: z.enum(['removal', 'protection', 'conflict', 'no_edit_access']),
  /** What a conflicting citation's source is called, when `blockedBy` is `conflict`. */
  conflictWith: z.string().nullable(),
  status: z.enum(['open', 'accepted', 'declined', 'stale', 'withdrawn']),
  captureId: z.string().uuid().nullable(),
  /** Who proposed it directly (an agent's kinote_edit); null for a capture's suggestions. */
  proposedBy: z.object({ type: z.enum(['user', 'agent']), id: z.string().uuid(), name: z.string() }).nullable(),
  createdAt: z.string(),
});
export type SuggestionSummary = z.infer<typeof SuggestionSummarySchema>;
export const SuggestionListSchema = z.array(SuggestionSummarySchema);

export const ReviewItemSchema = z.object({
  version: VersionSummarySchema.extend({
    /** The creator's display name (System for a connector, Former member for someone who left). */
    createdByName: z.string(),
  }),
  document: z.object({
    id: z.string().uuid(),
    title: z.string(),
    icon: z.string().nullable(),
    kind: z.enum(['page', 'file']),
    spaceId: z.string().uuid(),
    spaceName: z.string(),
  }),
  /** What was uploaded, for a file; null for a page. */
  file: z
    .object({ fileName: z.string(), mimeType: z.string(), sizeBytes: z.number().int().nonnegative() })
    .nullable(),
  contributors: z.array(VersionContributorSchema),
  canApprove: z.boolean(),
  /** The capture this snapshot's routed changes came from, if any. */
  capture: z
    .object({
      id: z.string().uuid(),
      senderName: z.string(),
      /** The capture's facts that landed where the reviewer can read, up to 280 characters. */
      excerpt: z.string(),
      /** Other pages the capture changed that the reviewer can read. */
      alsoApplied: z.array(z.object({ pageId: z.string().uuid(), title: z.string() })),
    })
    .nullable(),
  /** The page's open suggestions. */
  suggestions: z.array(SuggestionSummarySchema),
});
export type ReviewItem = z.infer<typeof ReviewItemSchema>;

/** Reply of GET /api/v1/reviews (oldest version first). */
export const ReviewListSchema = z.array(ReviewItemSchema);

/**
 * A request a person decides that has no held version to sit in: an open suggestion (a delete request, an edit
 * turned into a suggestion) on a page with nothing waiting for review. GET /api/v1/reviews/requests.
 */
export const ReviewRequestItemSchema = z.object({
  suggestion: SuggestionSummarySchema,
  document: z.object({
    id: z.string().uuid(),
    title: z.string(),
    icon: z.string().nullable(),
    kind: z.enum(['page', 'file']),
    spaceId: z.string().uuid(),
    spaceName: z.string(),
  }),
  canDecide: z.boolean(),
});
export type ReviewRequestItem = z.infer<typeof ReviewRequestItemSchema>;
export const ReviewRequestListSchema = z.array(ReviewRequestItemSchema);

/** Query of GET /api/v1/updates: how many recent changes to return (default 8, at most 30). */
export const UpdatesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(30).default(8),
});
export type UpdatesQuery = z.infer<typeof UpdatesQuerySchema>;

/**
 * One entry of the workspace updates feed: a version of a page (newest
 * first) with its page and space and who made it. `actor.type` is `system` for
 * a connector's version (`id` null, name "System"); a user who left the
 * workspace shows as "Former member". No markdown, blocks or Yjs bytes.
 */
/** Why a document needs someone: indexing failed, a version waits for a reviewer, or its edits aren't indexed yet. */
export const AttentionReasonSchema = z.enum(['failed', 'review', 'unindexed']);
export type AttentionReason = z.infer<typeof AttentionReasonSchema>;

/** One entry of GET /api/v1/attention: the document, why it needs attention, and its status as the page shows it. */
export const AttentionItemSchema = z.object({
  reason: AttentionReasonSchema,
  badge: z.string(),
  /** When it last changed: the live edit for a page, the latest version for a file. */
  changedAt: z.string().datetime(),
  document: z.object({
    id: z.string().uuid(),
    title: z.string(),
    kind: z.enum(['page', 'file']),
    spaceId: z.string().uuid(),
    spaceName: z.string(),
  }),
});
export type AttentionItem = z.infer<typeof AttentionItemSchema>;
export const AttentionListSchema = z.array(AttentionItemSchema);

export const UpdateItemSchema = z.object({
  versionId: z.string().uuid(),
  number: z.number().int(),
  status: z.enum(['pending_review', 'indexed', 'rejected', 'withdrawn', 'failed']),
  reason: VersionReasonSchema,
  createdAt: z.string().datetime(),
  document: z.object({
    id: z.string().uuid(),
    title: z.string(),
    kind: z.enum(['page', 'file']),
    spaceId: z.string().uuid(),
    spaceName: z.string(),
  }),
  actor: z.object({
    type: z.enum(['user', 'agent', 'system']),
    id: z.string().uuid().nullable(),
    name: z.string(),
  }),
});
export type UpdateItem = z.infer<typeof UpdateItemSchema>;

/** Reply of GET /api/v1/updates. */
export const UpdatesResponseSchema = z.array(UpdateItemSchema);

/**
 * A page the caller last changed or a file the caller uploaded, for Home's
 * Continue cards. `at` is the last block change or the upload time.
 */
export const RecentItemSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['page', 'file']),
  title: z.string(),
  icon: z.string().nullable(),
  spaceId: z.string().uuid(),
  spaceName: z.string(),
  at: z.string().datetime(),
});
export type RecentItem = z.infer<typeof RecentItemSchema>;

/** Reply of GET /api/v1/recent. */
export const RecentResponseSchema = z.array(RecentItemSchema);
export type RecentResponse = z.infer<typeof RecentResponseSchema>;

export const RecentQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(10).default(3),
});

/**
 * Reply of GET /api/v1/versions/:id: the summary plus the stored markdown (the
 * reviewed form), the stored BlockNote blocks and who contributed. Never
 * carries the Yjs snapshot bytes.
 */
export const VersionDetailSchema = VersionSummarySchema.extend({
  markdown: z.string().nullable(),
  blocks: z.array(z.unknown()),
  contributors: z.array(VersionContributorSchema),
});
export type VersionDetail = z.infer<typeof VersionDetailSchema>;

/**
 * One block in a diff, aligned by block id. `before` is the old text
 * (`changed`, `removed`), `after` the new text (`added`, `changed`,
 * `unchanged`). `author` is the last actor recorded for the block
 * (`block_activity`), set for `added` and `changed` only. `author.name` is the
 * author's display name, filled by GET /pages/:id/changes alone (`Former
 * member` / `Agent` when unknown to the tenant); /compare and the version diff
 * send none.
 */
export const BlockDiffEntrySchema = z.object({
  blockId: z.string(),
  change: z.enum(['added', 'removed', 'changed', 'unchanged']),
  /** The block type of the side the entry describes (after; before for removed). */
  type: z.string(),
  /** Heading level, headings only. */
  level: z.number().int().optional(),
  /** Nesting depth, 0 at the top. */
  depth: z.number().int().nonnegative().optional(),
  before: z.string().optional(),
  after: z.string().optional(),
  author: z
    .object({ type: z.enum(['user', 'agent']), id: z.string(), name: z.string().optional() })
    .optional(),
  /**
   * A drawing block's shapes added, changed and removed between the two sides,
   * and where to read each side's scene (GET /pages/:pageId/drawings/:drawingId?version=): a version number, or
   * null for the live page.
   */
  drawing: z
    .object({
      drawingId: z.string(),
      pageId: z.string(),
      beforeVersion: z.number().int().nullable(),
      afterVersion: z.number().int().nullable(),
      added: z.number().int(),
      changed: z.number().int(),
      removed: z.number().int(),
    })
    .optional(),
});
export type BlockDiffEntry = z.infer<typeof BlockDiffEntrySchema>;

/** Reply of GET /api/v1/pages/:id/drawings/:drawingId: a drawing's live elements, or a version's. */
export const DrawingSceneSchema = z.object({ elements: z.array(z.custom<DrawingElement>(isDrawingElement)) });
export type DrawingScene = z.infer<typeof DrawingSceneSchema>;

/** Reply of GET /api/v1/pages/:id/versions (newest first). */
/** A version in the page's history: the summary plus its author's display name (a member's name, an agent's name, "System" for a connector, "Former member" for someone who left). */
export const VersionListItemSchema = VersionSummarySchema.extend({ createdByName: z.string() });
export type VersionListItem = z.infer<typeof VersionListItemSchema>;
export const VersionListSchema = z.array(VersionListItemSchema);

/** Reply of GET /api/v1/pages/:id/changes, /compare and GET /api/v1/versions/:id/diff. */
export const BlockDiffSchema = z.array(BlockDiffEntrySchema);

/** Query of GET /api/v1/pages/:id/compare: two version numbers of the page. */
export const CompareQuerySchema = z.object({
  // max: the largest Postgres integer, so an oversize value is a 400, not a database error.
  from: z.coerce.number().int().positive().max(2147483647),
  to: z.coerce.number().int().positive().max(2147483647),
});

/**
 * Params of POST /api/v1/pages/:id/versions/:n/restore: the version number as
 * written in the URL, plain digits (no sign, decimals, exponent or leading
 * zero) and at most the largest Postgres integer. The handler answers a
 * failure with 404 `version_not_found`, the same as a number the page lacks.
 */
export const RestoreVersionParamsSchema = z.object({
  n: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .transform(Number)
    .pipe(z.number().int().max(2147483647)),
});

/** Reply of POST /api/v1/versions/:id/retry (no request body): the summary plus its document. */
export const RetryVersionResponseSchema = VersionSummarySchema.extend({
  documentId: z.string().uuid(),
});
export type RetryVersionResponse = z.infer<typeof RetryVersionResponseSchema>;

/**
 * The status dot a page shows in the tree, computed by the server (the
 * browser computes no status): `failed` (indexing failed), `review` (awaiting
 * approval), `editing` (live text changed in the last minute), else null.
 */
export const AttentionSchema = z.enum(['failed', 'review', 'editing']).nullable();
export type Attention = z.infer<typeof AttentionSchema>;

/**
 * One document in a space's tree (or archived list), as
 * GET /api/v1/spaces/:id/tree and /archived list them. `slug` is null for a
 * document that is not a page (files). `attention` is null in the archived
 * list; a file's dot is `failed` or `review`, never `editing`.
 */
export const TreeNodeSchema = z.object({
  id: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  position: z.string(),
  kind: z.enum(['page', 'file']),
  title: z.string(),
  icon: z.string().nullable(),
  slug: z.string().nullable(),
  attention: AttentionSchema,
  /** False for a page with nothing on it: a plain folder. */
  hasText: z.boolean(),
});
export type TreeNode = z.infer<typeof TreeNodeSchema>;

/** Reply of GET /api/v1/spaces/:id/tree and GET /api/v1/spaces/:id/archived. */
export const TreeResponseSchema = z.object({
  nodes: z.array(TreeNodeSchema),
});
export type TreeResponse = z.infer<typeof TreeResponseSchema>;

export const CollabTokenRequestSchema = z.object({
  /** The page format the tab was built for ({@link EDITOR_FORMAT}). */
  format: z.number().int().min(1).optional(),
});

export const CollabTokenResponseSchema = z.object({
  token: z.string(),
  expiresAt: z.string(),
  access: z.enum(['read', 'write']),
  /** The tab is older than the page format, so it may only read what it could otherwise write. */
  outdated: z.boolean().default(false),
});
export type CollabTokenResponse = z.infer<typeof CollabTokenResponseSchema>;

export const SearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(500),
  space_ids: z.array(z.string().uuid()).optional(),
  limit: z.number().int().min(1).max(50).default(10),
});

export const AskRequestSchema = z.object({
  question: z.string().trim().min(1).max(1000),
  space_ids: z.array(z.string().uuid()).optional(),
});

/** One ranked passage of a search: a chunk of an indexed version, with how to cite it. */
export const SearchPassageSchema = z.object({
  chunkId: z.string().uuid(),
  documentId: z.string().uuid(),
  versionId: z.string().uuid(),
  versionNumber: z.number().int(),
  versionTitle: z.string(),
  spaceId: z.string().uuid(),
  icon: z.string().nullable(),
  text: z.string(),
  headingPath: z.array(z.string()),
  blockIds: z.array(z.string()),
  /** Whether the passage is from a page or an uploaded file; for a file, the pages (or sheets or slides) it spans. */
  documentKind: z.enum(['page', 'file']),
  pageFrom: z.number().int().nullable(),
  pageTo: z.number().int().nullable(),
  citeAs: z.string(),
  rrfScore: z.number(),
  /** Cosine distance from the query; null when only the keyword branch found the passage. */
  vectorDistance: z.number().nullable(),
});
export type SearchPassage = z.infer<typeof SearchPassageSchema>;

/** Reply of POST /api/v1/search. */
export const SearchResponseSchema = z.object({
  passages: z.array(SearchPassageSchema),
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

export const AskCitationSchema = z.object({
  citeAs: z.string(),
  documentId: z.string().uuid(),
  versionId: z.string().uuid(),
  versionNumber: z.number().int(),
  chunkId: z.string().uuid(),
  blockIds: z.array(z.string()),
  documentKind: z.enum(['page', 'file']),
  documentTitle: z.string(),
  spaceId: z.string().uuid(),
  pageFrom: z.number().int().nullable(),
  pageTo: z.number().int().nullable(),
  quote: z.string(),
});
export type AskCitation = z.infer<typeof AskCitationSchema>;

/** Reply of POST /api/v1/ask. */
export const AskResponseSchema = z.object({
  answer: z.string(),
  foundRelevant: z.boolean(),
  citations: z.array(AskCitationSchema),
});
export type AskResponse = z.infer<typeof AskResponseSchema>;

// Request bodies as a caller writes them (before defaults and transforms apply).
export type SignUpRequest = z.input<typeof SignUpRequestSchema>;
export type SignInRequest = z.input<typeof SignInRequestSchema>;
export type CreateTenantRequest = z.input<typeof CreateTenantRequestSchema>;
export type InviteMemberRequest = z.input<typeof InviteMemberRequestSchema>;
export type AcceptInvitationRequest = z.input<typeof AcceptInvitationRequestSchema>;
export type CreateSpaceRequest = z.input<typeof CreateSpaceRequestSchema>;
export type UpdateSpaceSettings = z.input<typeof UpdateSpaceSettingsSchema>;
export type UpsertSpaceGrant = z.input<typeof UpsertSpaceGrantSchema>;
export type UpdateMemberRoleRequest = z.input<typeof UpdateMemberRoleRequestSchema>;
export type CreateGroupRequest = z.input<typeof CreateGroupRequestSchema>;
export type AddGroupMemberRequest = z.input<typeof AddGroupMemberRequestSchema>;
export type CreatePageRequest = z.input<typeof CreatePageRequestSchema>;
export type MovePageRequest = z.input<typeof MovePageRequestSchema>;
export type ApproveVersionRequest = z.input<typeof ApproveVersionRequestSchema>;
export type RejectVersionRequest = z.input<typeof RejectVersionRequestSchema>;
export type SearchRequest = z.input<typeof SearchRequestSchema>;
export type AskRequest = z.input<typeof AskRequestSchema>;

/**
 * Internal (API-to-collab) endpoints. Authenticated by the shared
 * `x-internal-secret` header, never exposed to browsers.
 */
export const CollabFlushRequestSchema = z.object({
  documentName: z.string().min(1).max(200),
});
export type CollabFlushRequest = z.infer<typeof CollabFlushRequestSchema>;

/**
 * Closes every live editing connection of a tenant (only those of `user_id`
 * when given), after an admin change that can alter access. The clients
 * reconnect and authenticate again, so the new role applies at once.
 */
export const CollabRevokeRequestSchema = z.object({
  tenant_id: z.string().uuid(),
  user_id: z.string().uuid().optional(),
});
export type CollabRevokeRequest = z.infer<typeof CollabRevokeRequestSchema>;

/**
 * Replaces a live page's BlockNote content and title. `source` decides the
 * attribution: an `agent` change marks the page agent-changed, a `restore`
 * never does. The two are tied: only an agent makes an `agent` change, and a
 * restore is always a person's. At least one block (an empty block group is
 * not a valid BlockNote document).
 */
export const CollabReplaceBlocksRequestSchema = z
  .object({
    documentName: z.string().min(1).max(200),
    title: z.string().trim().min(1).max(200),
    blocks: z.array(z.record(z.unknown())).min(1).max(10_000),
    actor: z.object({
      type: z.enum(['user', 'agent']),
      id: z.string().uuid(),
    }),
    source: z.enum(['restore', 'agent']),
    /** When given, the page's whole `fields` map becomes these values (a restore brings back a version's fields). */
    fields: z.record(z.string().uuid(), z.unknown()).optional(),
    /** Drawing scenes to bring back, by drawing id: each becomes exactly these elements (the rest are tombstoned). */
    drawings: z
      .record(z.string().min(1).max(100), z.array(z.custom<DrawingElement>(isDrawingElement, 'Not a drawing element.')).max(MAX_DRAWING_ELEMENTS))
      .optional(),
  })
  .superRefine((req, ctx) => {
    const expected = req.source === 'agent' ? 'agent' : 'user';
    if (req.actor.type !== expected) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['actor', 'type'],
        message: `A ${req.source} change must be made by a${expected === 'agent' ? 'n agent' : ' user'}.`,
      });
    }
  });
export type CollabReplaceBlocksRequest = z.infer<typeof CollabReplaceBlocksRequestSchema>;

/**
 * Body of POST /internal/set-title: renames a live page. Only the title
 * changes; the blocks are untouched. The actor is the person (or agent) the
 * change is attributed to.
 */
export const CollabSetTitleRequestSchema = z.object({
  documentName: z.string().min(1).max(200),
  title: z.string().trim().min(1).max(200),
  actor: z.object({
    type: z.enum(['user', 'agent']),
    id: z.string().uuid(),
  }),
});
export type CollabSetTitleRequest = z.infer<typeof CollabSetTitleRequestSchema>;

/** The most top-level blocks a replaced page may have. */
export const MAX_PAGE_PARTS = 10_000;

const BlocksSchema = z.array(z.record(z.unknown())).min(1).max(1_000);

/**
 * Body of POST /internal/set-fields: sets field values of a live page in one
 * attributed change; null removes a value. Values are not checked here (the
 * caller checked them against the collection's fields).
 */
export const CollabSetFieldsRequestSchema = z
  .object({
    documentName: z.string().min(1).max(200),
    actor: z.object({ type: z.enum(['user', 'agent']), id: z.string().uuid() }),
    source: z.enum(['agent', 'human']),
    values: z
      .record(z.string().uuid(), z.unknown())
      .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 100, 'Between 1 and 100 values.'),
  })
  .superRefine((req, ctx) => {
    const expected = req.source === 'agent' ? 'agent' : 'user';
    if (req.actor.type !== expected) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['actor', 'type'], message: `A ${req.source} change must be made by a${expected === 'agent' ? 'n agent' : ' user'}.` });
    }
  });
export type CollabSetFieldsRequest = z.infer<typeof CollabSetFieldsRequestSchema>;

/**
 * Body of POST /internal/apply-block-ops: changes single top-level blocks of a
 * live page, all in one attributed change. `agent` changes are made by an
 * agent, `human` ones by a user (an undo is the person's own edit).
 */
export const CollabApplyBlockOpsRequestSchema = z
  .object({
    documentName: z.string().min(1).max(200),
    actor: z.object({
      type: z.enum(['user', 'agent']),
      id: z.string().uuid(),
    }),
    source: z.enum(['agent', 'human']),
    ops: z
      .array(
        z.discriminatedUnion('op', [
          z.object({ op: z.literal('insert_after'), after: z.string().min(1).max(100).nullable(), blocks: BlocksSchema }),
          z.object({
            op: z.literal('replace'),
            blockId: z.string().min(1).max(100),
            blocks: BlocksSchema,
            expectedText: z.string().max(100_000).optional(),
          }),
          z.object({
            op: z.literal('remove'),
            blockId: z.string().min(1).max(100),
            expectedText: z.string().max(100_000).optional(),
          }),
          /** Sets a field value (null clears it); `expected` is `canonicalFieldJson` of the value the caller saw. */
          z.object({
            op: z.literal('set_field'),
            fieldId: z.string().uuid(),
            value: z.unknown(),
            expected: z.string().max(100_000).optional(),
          }),
        ])
      )
      .min(1)
      .max(200),
  })
  .superRefine((req, ctx) => {
    const expected = req.source === 'agent' ? 'agent' : 'user';
    if (req.actor.type !== expected) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['actor', 'type'],
        message: `A ${req.source} change must be made by a${expected === 'agent' ? 'n agent' : ' user'}.`,
      });
    }
  });
export type CollabApplyBlockOpsRequest = z.infer<typeof CollabApplyBlockOpsRequestSchema>;

/**
 * Body of POST /internal/replace-page: an agent's new title and text for a live page, as the blocks to keep and the
 * blocks to write, in order. `expected` is `docFingerprint` of the page the plan was made from: any change since is
 * 409 `block_changed`, and nothing is applied.
 */
export const CollabReplacePageRequestSchema = z.object({
  documentName: z.string().min(1).max(200),
  title: z.string().trim().min(1).max(200),
  actor: z.object({ type: z.literal('agent'), id: z.string().uuid() }),
  expected: z.string().length(64),
  parts: z
    .array(z.union([z.object({ keep: z.string().min(1).max(100) }).strict(), z.object({ block: z.record(z.unknown()) }).strict()]))
    .min(1)
    .max(MAX_PAGE_PARTS),
});
export type CollabReplacePageRequest = z.infer<typeof CollabReplacePageRequestSchema>;

// ---------------------------------------------------------------------------
// Files (Slice 2)
// ---------------------------------------------------------------------------

/** What a file is, decided by the server from its bytes. `other` is anything else a person keeps here (SVG and XML too): plain bytes, only ever downloaded. Agents and sources can't send it. HTML is read as text and only ever served as plain text. */
export const FILE_TYPES = [
  'pdf',
  'docx',
  'pptx',
  'xlsx',
  'csv',
  'txt',
  'md',
  'json',
  'yaml',
  'html',
  'code',
  'png',
  'jpeg',
  'webp',
  'gif',
  'audio',
  'video',
  'other',
] as const;
export const FileTypeSchema = z.enum(FILE_TYPES);
export type FileType = z.infer<typeof FileTypeSchema>;

/** A short-lived signed link for playing an audio or video version (a media element cannot send the bearer header). */
export const MediaUrlSchema = z.object({ url: z.string(), expiresAt: z.string() });
export type MediaUrl = z.infer<typeof MediaUrlSchema>;

/** One run of extracted text: a section of prose or a whole table, with where it sits (page, sheet or slide). */
export const ExtractedSectionSchema = z.object({
  headingPath: z.array(z.string()),
  pageFrom: z.number().int().positive().nullable(),
  pageTo: z.number().int().positive().nullable(),
  kind: z.enum(['text', 'table']),
  text: z.string(),
});
export type ExtractedSection = z.infer<typeof ExtractedSectionSchema>;

/** The extractor's answer, stored beside the file as `extracted.json`. Shared with the Python service. */
export const ExtractedDocumentSchema = z.object({
  pageCount: z.number().int().nonnegative().nullable(),
  sections: z.array(ExtractedSectionSchema),
  ocrUsed: z.boolean(),
});
export type ExtractedDocument = z.infer<typeof ExtractedDocumentSchema>;

/** The text fields of the multipart upload (the file itself is the one file part). */
export const UploadFileFieldsSchema = z.object({
  space_id: z.string().uuid().optional(),
  parent_id: z.string().uuid().optional(),
  /** `true` keeps the bytes as a new document under the parent, even when they exist elsewhere. */
  copy: z.enum(['true', 'false']).optional(),
  /** Names this upload: sent again after a lost reply, it answers the file already made. */
  client_ref: z.string().uuid().optional(),
});
export type UploadFileFields = z.infer<typeof UploadFileFieldsSchema>;

/** A version of a file: the 12 summary keys plus what was uploaded and whether it has searchable text (read, and not set aside as `stored`). */
export const FileVersionSchema = VersionSummarySchema.extend({
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  hasText: z.boolean(),
  /** Whether `GET /versions/:id/thumbnail` has something to give; null: not yet, or a server from before it. */
  thumbnail: ThumbnailStateSchema.nullable().default(null),
});
export type FileVersion = z.infer<typeof FileVersionSchema>;

/** Reply of GET /api/v1/files/:id/versions (newest first), each with who made it. */
export const FileVersionListSchema = z.array(FileVersionSchema.extend({ createdByName: z.string() }));
export type FileVersionList = z.infer<typeof FileVersionListSchema>;

/** Reply of GET /api/v1/files/:id: the file, its server-computed badge and its latest, indexed and published versions. */
export const FileDetailsSchema = z.object({
  id: z.string().uuid(),
  spaceId: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  title: z.string(),
  archivedAt: z.string().datetime().nullable(),
  placement: z.enum(['pinned', 'synced']),
  sourceDeletedAt: z.string().datetime().nullable(),
  badge: z.string(),
  latestVersion: FileVersionSchema.nullable(),
  /** Who approved or turned down the latest version; null for readers, and while nobody has. */
  reviewedByName: z.string().nullable(),
  indexedVersion: FileVersionSchema.nullable(),
  /** What readers below editor open: the indexed version, or a version with no text once settled. */
  publishedVersion: FileVersionSchema.nullable(),
});
export type FileDetails = z.infer<typeof FileDetailsSchema>;

/** Reply of POST /api/v1/files and POST /api/v1/files/:id/versions. `unchanged`: the same bytes were already there. */
export const UploadFileResponseSchema = z.object({
  document: DocumentSummarySchema,
  version: FileVersionSchema,
  unchanged: z.boolean(),
});
export type UploadFileResponse = z.infer<typeof UploadFileResponseSchema>;

/** Body of POST /api/v1/files/:id/move: the same as moving a page. */
export const MoveFileRequestSchema = MovePageRequestSchema;
export type MoveFileRequest = z.input<typeof MoveFileRequestSchema>;

/**
 * Reply of GET /api/v1/versions/:id/chunks: the extracted text and the chunks
 * as they are (or would be) indexed. `ready` is false while the text is still
 * being read; `indexed` is true when this is the document's searchable version.
 */
export const ChunkInspectorSchema = z.object({
  versionId: z.string().uuid(),
  indexed: z.boolean(),
  ready: z.boolean(),
  pageCount: z.number().int().nonnegative().nullable(),
  ocrUsed: z.boolean(),
  sections: z.array(ExtractedSectionSchema),
  chunks: z.array(
    z.object({
      ordinal: z.number().int().nonnegative(),
      headingPath: z.array(z.string()),
      pageFrom: z.number().int().nullable(),
      pageTo: z.number().int().nullable(),
      text: z.string(),
      tokenCount: z.number().int().nonnegative(),
    })
  ),
});
export type ChunkInspector = z.infer<typeof ChunkInspectorSchema>;

// --- Sources (upload API) ---------------------------------------------------

/** The id a script gives a file: 1 to 256 characters, no control characters. */
export const ExternalIdSchema = z
  .string()
  .min(1)
  .max(256)
  // eslint-disable-next-line no-control-regex
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'must not contain control characters');

const SourceNameSchema = z.string().trim().min(1).max(80);

export const CreateSourceRequestSchema = z.object({
  name: SourceNameSchema,
  target_space_id: z.string().uuid(),
});
export type CreateSourceRequest = z.input<typeof CreateSourceRequestSchema>;

export const UpdateSourceRequestSchema = z
  .object({
    name: SourceNameSchema.optional(),
    target_space_id: z.string().uuid().optional(),
    trusted: z.boolean().optional(),
    status: z.enum(['active', 'paused']).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'nothing to change');
export type UpdateSourceRequest = z.input<typeof UpdateSourceRequestSchema>;

export const CreateSourceTokenRequestSchema = z.object({
  name: SourceNameSchema,
  /** Days the token works (1 to 365); 90 when left out. Tokens never live for ever. */
  expires_in_days: z.number().int().min(1).max(365).optional(),
});
/** A source token's life when the request doesn't say. */
export const DEFAULT_SOURCE_TOKEN_DAYS = 90;
export type CreateSourceTokenRequest = z.input<typeof CreateSourceTokenRequestSchema>;

/** A token as listed: never its secret or hash, only the first characters of the secret. */
export const SourceTokenSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  /**
   * Who made the token, and their role in the workspace now: null once they
   * have left or been removed. A token keeps working after its maker goes,
   * so the admin pages point those out.
   */
  createdBy: z.object({ id: z.string().uuid(), name: z.string(), role: TenantRoleSchema.nullable() }),
});
export type SourceToken = z.infer<typeof SourceTokenSchema>;

/** POST /api/v1/source-tokens/revoke (tenant admin): revokes every unrevoked token one person made. */
export const RevokeSourceTokensRequestSchema = z.object({ created_by: z.string().uuid() });
export const RevokeSourceTokensResponseSchema = z.object({ revoked: z.number().int().nonnegative() });
export type RevokeSourceTokensRequest = z.input<typeof RevokeSourceTokensRequestSchema>;
export type RevokeSourceTokensResponse = z.infer<typeof RevokeSourceTokensResponseSchema>;

export const SourceSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('upload_api'),
  name: z.string(),
  targetSpaceId: z.string().uuid(),
  targetSpaceName: z.string(),
  trusted: z.boolean(),
  status: z.enum(['active', 'paused']),
  itemCount: z.number().int().nonnegative(),
  lastSyncAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  tokens: z.array(SourceTokenSchema),
});
export type Source = z.infer<typeof SourceSchema>;
export const SourceListSchema = z.array(SourceSchema);

/** Reply of POST /api/v1/sources/:id/tokens: the only time the secret is shown. */
export const CreateSourceTokenResponseSchema = z.object({
  token: z.string(),
  info: SourceTokenSchema,
});
export type CreateSourceTokenResponse = z.infer<typeof CreateSourceTokenResponseSchema>;

// --- Agents (MCP) -----------------------------------------------------------

/** What an agent token may do: `read` (browse, search, read, related, ask), `capture`, `edit`. */
export const AGENT_SCOPES = ['read', 'capture', 'edit'] as const;
export const AgentScopeSchema = z.enum(AGENT_SCOPES);
export type AgentScope = z.infer<typeof AgentScopeSchema>;
/** An agent token's life when the request doesn't say. */
export const DEFAULT_AGENT_TOKEN_DAYS = 90;

const AgentNameSchema = z.string().trim().min(1).max(80);
const DailyAiLimitSchema = z.number().int().min(1).max(100_000);

/** An agent token as listed: never its secret or hash, only the first 8 characters of the secret. */
export const AgentTokenSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(AgentScopeSchema),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  /** When the key was last turned away at sign-in, and why. */
  lastRefusedAt: z.string().datetime().nullable(),
  lastRefusedReason: z.enum(['expired', 'revoked', 'agent_disabled', 'owner_left']).nullable(),
});
export type AgentToken = z.infer<typeof AgentTokenSchema>;

export const AgentSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  /** The user the agent belongs to; it never reaches more than they can. `role` is null once they have left. */
  owner: z.object({ id: z.string().uuid(), name: z.string(), role: TenantRoleSchema.nullable() }),
  createdAt: z.string().datetime(),
  disabledAt: z.string().datetime().nullable(),
  /** AI actions a day; null means the default (100). */
  dailyAiLimit: z.number().int().nullable(),
  /** Its routed changes wait for review even in a space without review. */
  alwaysReview: z.boolean(),
  approveInClient: z.boolean(),
  grants: z.array(z.object({ spaceId: z.string().uuid(), spaceName: z.string(), role: z.enum(['viewer', 'editor']) })),
  tokens: z.array(AgentTokenSchema),
  /** What waits for a person because of it, as Reviews page items (the Reviews page's agent filter lists the same). */
  waiting: z.object({ versions: z.number().int(), suggestions: z.number().int(), captures: z.number().int(), total: z.number().int() }),
  /** Refused tool calls and sign-ins in the last 24 hours, and up to five of the most recent. */
  refusals: z.object({
    last24h: z.number().int(),
    recent: z.array(
      z.object({ at: z.string().datetime(), source: z.enum(['sign_in', 'tool']), tool: z.string().nullable(), reason: z.string() })
    ),
  }),
  /** For each space it has a grant on: whether its changes wait for review there. */
  review: z.array(z.object({ spaceId: z.string().uuid(), spaceName: z.string(), spaceRequiresReview: z.boolean(), changesWait: z.boolean() })),
});
export type Agent = z.infer<typeof AgentSchema>;
export const AgentListSchema = z.array(AgentSchema);

export const CreateAgentRequestSchema = z.object({
  name: AgentNameSchema,
  daily_ai_limit: DailyAiLimitSchema.optional(),
});
export type CreateAgentRequest = z.input<typeof CreateAgentRequestSchema>;

export const UpdateAgentRequestSchema = z
  .object({
    name: AgentNameSchema.optional(),
    disabled: z.boolean().optional(),
    daily_ai_limit: DailyAiLimitSchema.nullable().optional(),
    always_review: z.boolean().optional(),
    approve_in_client: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'nothing to change');
export type UpdateAgentRequest = z.input<typeof UpdateAgentRequestSchema>;

/** Stop an agent: disable it and undo what it captured since `since`. */
export const StopAgentRequestSchema = z.object({ since: z.string().datetime() });
/** What Stop and undo reverses besides captures, by kind (GET .../stop-preview, and the stop's result). */
const UndoCountsShape = {
  created: z.number().int(),
  edited: z.number().int(),
  deleted: z.number().int(),
  moved: z.number().int(),
  restored: z.number().int(),
  suggestions: z.number().int(),
  /** Left because someone else changed the page after the agent. */
  kept: z.number().int(),
  /** Files it replaced: not undone. */
  filesNotUndone: z.array(z.object({ id: z.string().uuid(), title: z.string() })),
};
export const StopPreviewSchema = z.object({ captures: z.number().int(), ...UndoCountsShape });
export type StopPreview = z.infer<typeof StopPreviewSchema>;
export const StopAgentResponseSchema = z.object({
  agent: AgentSchema,
  undone: z.number().int(),
  changedSince: z.number().int(),
  captures: z.number().int(),
  ...UndoCountsShape,
});
export type StopAgentResponse = z.infer<typeof StopAgentResponseSchema>;

/** Workspace settings for agents (Settings → Agents). */
export const AgentSettingsSchema = z.object({ agentsMayAnswer: z.boolean() });
export type AgentSettings = z.infer<typeof AgentSettingsSchema>;
export const UpdateAgentSettingsRequestSchema = z.object({ agents_may_answer: z.boolean() });

export const IssueAgentTokenRequestSchema = z.object({
  name: AgentNameSchema,
  scopes: z
    .array(AgentScopeSchema)
    .min(1)
    .refine((v) => new Set(v).size === v.length, 'scopes must not repeat'),
  /** Days the token works (1 to 365); 90 when left out. */
  expires_in_days: z.number().int().min(1).max(365).optional(),
});
export type IssueAgentTokenRequest = z.input<typeof IssueAgentTokenRequestSchema>;

/** Reply of POST /api/v1/agents/:id/tokens: the only time the secret is shown. */
export const IssueAgentTokenResponseSchema = z.object({ token: z.string(), info: AgentTokenSchema });
export type IssueAgentTokenResponse = z.infer<typeof IssueAgentTokenResponseSchema>;

// ---------------------------------------------------------------------------
// Browser sign-in for MCP clients (OAuth 2.1 authorization code with PKCE)
// ---------------------------------------------------------------------------

/** The scopes a browser sign-in can grant today; capture and edit wait for their tools. */
/** What a browser sign-in may allow: reading always; filing captures when the client asks and the person ticks it. */
export const OAUTH_SCOPES = ['read', 'capture', 'edit'] as const;
/** An access token from a browser sign-in lasts an hour; its refresh token 90 days from its last use. */
export const OAUTH_ACCESS_TOKEN_SECONDS = 3600;

/** The authorization request as the client sent it (the query of /oauth/authorize), echoed back with the decision. */
export const OAuthAuthorizeParamsSchema = z.object({
  response_type: z.string().optional(),
  client_id: z.string().optional(),
  redirect_uri: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  scope: z.string().optional(),
  resource: z.string().optional(),
  state: z.string().optional(),
});
export type OAuthAuthorizeParams = z.infer<typeof OAuthAuthorizeParamsSchema>;

/** GET /api/v1/oauth/authorize: what the sign-in page shows, or where an invalid request goes back to. */
export const OAuthAuthorizeCheckSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ask'),
    /** The client's name is its own claim; the redirect address is what tells clients apart. */
    client: z.object({ name: z.string(), redirectUri: z.string() }),
    scopes: z.array(z.enum(OAUTH_SCOPES)),
    workspaces: z.array(
      z.object({
        tenantId: z.string().uuid(),
        name: z.string(),
        slug: z.string(),
        spaces: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
      })
    ),
  }),
  z.object({ status: z.literal('redirect'), to: z.string() }),
]);
export type OAuthAuthorizeCheck = z.infer<typeof OAuthAuthorizeCheckSchema>;

/** POST /api/v1/oauth/authorize (session only): the member's answer; Allow names the workspace picked. */
export const OAuthDecisionSchema = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('allow'),
    tenant_id: z.string().uuid(),
    agent_name: AgentNameSchema,
    space_ids: z.array(z.string().uuid()).min(1).max(100),
    /** Also let it file captures (only when the client asked for the capture scope): editor access to the spaces. */
    capture: z.boolean().default(false),
    /** Also let it make precise edits (only when the client asked for the edit scope): editor access to the spaces. */
    edit: z.boolean().default(false),
  }),
  z.object({ decision: z.literal('deny') }),
]);
export type OAuthDecision = z.input<typeof OAuthDecisionSchema>;

/** Where the browser goes next: the client's redirect address, with a code or an error. */
export const OAuthDecisionResponseSchema = z.object({ to: z.string() });
export type OAuthDecisionResponse = z.infer<typeof OAuthDecisionResponseSchema>;

/** Reply of PUT /api/v1/source/files/:externalId. `created`: a new document (not just a new version). */
export const SourcePutResponseSchema = UploadFileResponseSchema.extend({ created: z.boolean() });
export type SourcePutResponse = z.infer<typeof SourcePutResponseSchema>;

/** Reply of DELETE /api/v1/source/files/:externalId. */
export const SourceDeleteResponseSchema = z.object({ removed: z.literal(true) });
export type SourceDeleteResponse = z.infer<typeof SourceDeleteResponseSchema>;

/**
 * Reply of GET /api/v1/versions/:id/text: the text read from a file version, section by section,
 * without chunks (so a viewer can see what an editor sees, minus how it is cut for search).
 * `pageCount` is null while the text has not been read.
 */
export const VersionTextSchema = z.object({
  versionId: z.string().uuid(),
  pageCount: z.number().int().nonnegative().nullable(),
  ocrUsed: z.boolean(),
  sections: z.array(ExtractedSectionSchema),
});
export type VersionText = z.infer<typeof VersionTextSchema>;

// ---------------------------------------------------------------------------
// Routing engine: captures, receipts and suggestions
// ---------------------------------------------------------------------------

/** Longest capture text accepted (`capture_too_long` above it). */
export const MAX_CAPTURE_CHARS = 20_000;

export const CreateCaptureRequestSchema = z
  .object({
    /** What was typed; may be empty when a file is sent. */
    text: z.string().trim().default(''),
    /** A file in the sender's Inbox (uploaded first): its text is read and routed after the typed text. */
    file_id: z.string().uuid().optional(),
    scope_space_id: z.string().uuid().optional(),
    scope_page_id: z.string().uuid().optional(),
    /** auto: the engine decides (a file is a document); document: always also a new page; updates: never a new page. */
    shape: z.enum(['auto', 'document', 'updates']).default('auto'),
    /** The attached file: auto decides by meaning (and by the typed note); keep files it in the wiki; inbox leaves it there. */
    keep_file: z.enum(['auto', 'keep', 'inbox']).default('auto'),
  })
  .refine((c) => c.text !== '' || c.file_id !== undefined, { message: 'Write something or attach a file.' });

export const CaptureStatusSchema = z.enum(['queued', 'routing', 'waiting_for_answer', 'previewed', 'done', 'failed', 'cancelled']);
export type CaptureStatus = z.infer<typeof CaptureStatusSchema>;

export const CaptureSummarySchema = z.object({
  id: z.string().uuid(),
  senderType: z.enum(['user', 'agent']),
  senderId: z.string().uuid(),
  /** The sender's display name (Former member for someone who left). */
  senderName: z.string(),
  channel: z.enum(['console', 'mcp']),
  text: z.string(),
  scopeSpaceId: z.string().uuid().nullable(),
  scopePageId: z.string().uuid().nullable(),
  status: CaptureStatusSchema,
  error: z.string().nullable(),
  /** Planned only: nothing changes until the sender applies the preview. */
  preview: z.boolean(),
  /** What became of the attached file; null without one, or before it was decided. */
  fileOutcome: z.enum(['with_document', 'placed', 'inbox']).nullable(),
  fileReason: z.string().nullable(),
  shapeMode: z.enum(['auto', 'document', 'updates']),
  /** Null until the capture is split. */
  shape: z.enum(['document', 'updates']).nullable(),
  /** The file sent with it; null for typed text only, or when the file is gone. */
  file: z.object({ id: z.string().uuid(), name: z.string(), mimeType: z.string().nullable() }).nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type CaptureSummary = z.infer<typeof CaptureSummarySchema>;
export const CaptureListSchema = z.array(CaptureSummarySchema);

export const CaptureListQuerySchema = z.object({ before: z.string().datetime().optional() });

export const CaptureMessageSchema = z.object({
  id: z.string().uuid(),
  author: z.enum(['engine', 'sender']),
  body: z.string(),
  options: z.array(z.object({ entityId: z.string().uuid(), label: z.string() })).nullable(),
  answersMessageId: z.string().uuid().nullable(),
  choice: z.string().nullable(),
  createdAt: z.string(),
});


export const CaptureChangeSchema = z.object({
  id: z.string().uuid(),
  /** Null for the blocks of a document capture's own page. */
  factId: z.string().uuid().nullable(),
  documentId: z.string().uuid(),
  op: z.enum(['insert', 'replace', 'create_page', 'set_field']),
  blockId: z.string(),
  beforeMarkdown: z.string().nullable(),
  afterMarkdown: z.string(),
  status: z.enum(['applied', 'undone', 'moved']),
  reason: z.string().nullable(),
  /** The field change of a `set_field` row; null for block changes. */
  field: FieldChangeSchema.nullable(),
});
export type CaptureChange = z.infer<typeof CaptureChangeSchema>;
export const CaptureChangeListSchema = z.array(CaptureChangeSchema);

export const CaptureReceiptSchema = z.object({
  spaces: z.array(
    z.object({
      spaceId: z.string().uuid(),
      spaceName: z.string(),
      pages: z.array(
        z.object({
          documentId: z.string().uuid(),
          title: z.string(),
          /** applied: indexed or indexing; waiting_review: its snapshot waits; suggestion: only suggestions. */
          outcome: z.enum(['applied', 'waiting_review', 'suggestion']),
          changes: z.array(CaptureChangeSchema),
          suggestions: z.array(SuggestionSummarySchema),
        })
      ),
    })
  ),
  /** Changes on pages in spaces the viewer cannot read: counted, never shown. */
  hiddenChanges: z.number().int().nonnegative(),
  alreadyKnown: z.array(z.object({ factId: z.string().uuid(), statement: z.string() })),
  needsHome: z.array(z.object({ factId: z.string().uuid(), statement: z.string(), reason: z.string().nullable() })),
  /** The page a document capture became (or is waiting to become); null for updates or a page the viewer cannot read. */
  document: z
    .object({
      pageId: z.string().uuid().nullable(),
      title: z.string(),
      outcome: z.enum(['pending', 'needs_home', 'created']),
      parentTitle: z.string().nullable(),
      spaceName: z.string().nullable(),
      reason: z.string().nullable(),
      /** The page's own changes (Undo archives the page). */
      changeIds: z.array(z.string().uuid()),
    })
    .nullable(),
  /** Facts kept only on the document's page. */
  filedInDocument: z.array(z.object({ factId: z.string().uuid(), statement: z.string() })),
  /** What became of the attached file, and where it is now; null without one or before it was decided. */
  file: z
    .object({
      outcome: z.enum(['with_document', 'placed', 'inbox']),
      reason: z.string().nullable(),
      fileId: z.string().uuid(),
      parentId: z.string().uuid().nullable(),
      spaceId: z.string().uuid(),
    })
    .nullable(),
});
export type CaptureReceipt = z.infer<typeof CaptureReceiptSchema>;

export const CaptureDetailSchema = z.object({
  capture: CaptureSummarySchema,
  thread: z.array(CaptureMessageSchema),
  receipt: CaptureReceiptSchema,
});
export type CaptureDetail = z.infer<typeof CaptureDetailSchema>;

/** Apply a previewed capture: drop some facts, file some on a page of the sender's choosing, the rest as planned. */
export const ApplyCapturePreviewRequestSchema = z.object({
  skip: z.array(z.string().uuid()).max(100).default([]),
  place: z.array(z.object({ fact_id: z.string().uuid(), document_id: z.string().uuid() })).max(100).default([]),
});
export type ApplyCapturePreviewRequest = z.input<typeof ApplyCapturePreviewRequestSchema>;

export const AnswerCaptureRequestSchema = z.object({
  message_id: z.string().uuid(),
  choice: z.string().uuid(),
});

export const UndoChangesResponseSchema = z.object({
  undone: z.array(z.string().uuid()),
  /** Changes whose block a person changed since: left alone. */
  changedSince: z.array(z.string().uuid()),
});
export type UndoChangesResponse = z.infer<typeof UndoChangesResponseSchema>;

export const MoveChangeRequestSchema = z.object({ target_page_id: z.string().uuid() });
export const MoveChangeResponseSchema = z.object({ moved: z.string().uuid(), factId: z.string().uuid() });

export const PlaceFactRequestSchema = z.object({ document_id: z.string().uuid() });

export const NeedsHomeItemSchema = z.object({
  factId: z.string().uuid(),
  captureId: z.string().uuid(),
  statement: z.string(),
  reason: z.string().nullable(),
  createdAt: z.string(),
});
export type NeedsHomeItem = z.infer<typeof NeedsHomeItemSchema>;
export const NeedsHomeListSchema = z.array(NeedsHomeItemSchema);

/** A document capture waiting for a person to choose where its page goes. */
export const NeedsHomeDocumentSchema = z.object({
  captureId: z.string().uuid(),
  title: z.string(),
  subject: z.string().nullable(),
  reason: z.string().nullable(),
  options: z.array(z.object({ pageId: z.string().uuid(), title: z.string(), spaceId: z.string().uuid(), spaceName: z.string() })),
  createdAt: z.string(),
});
export type NeedsHomeDocument = z.infer<typeof NeedsHomeDocumentSchema>;
export const NeedsHomeDocumentListSchema = z.array(NeedsHomeDocumentSchema);

/** Where a waiting document's page goes: under a page, or at the top of a space. */
export const PlaceDocumentRequestSchema = z
  .object({
    parent_page_id: z.string().uuid().optional(),
    space_id: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200).optional(),
  })
  .refine((b) => (b.parent_page_id === undefined) !== (b.space_id === undefined), {
    message: 'Give a parent page or a space, not both.',
  });

export const MoveDocumentRequestSchema = z.object({ parent_page_id: z.string().uuid() });
export const FactStatusSchema = z.object({
  factId: z.string().uuid(),
  outcome: z.enum([
    'pending',
    'applied',
    'waiting_review',
    'suggested',
    'needs_home',
    'already_known',
    'dismissed',
    'undone',
    'filed_in_document',
  ]),
});

/** GET /api/v1/link-targets: pages for the `[[` picker, best title match first (recent pages when `q` is empty). */
export const LinkTargetQuerySchema = z.object({
  q: z.string().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});
export const LinkTargetSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  icon: z.string().nullable(),
  spaceId: z.string().uuid(),
  spaceName: z.string(),
  /** The parent page's title, to tell same-named pages apart. */
  parentTitle: z.string().nullable(),
});
export type LinkTarget = z.infer<typeof LinkTargetSchema>;
export const LinkTargetListSchema = z.array(LinkTargetSchema);

/** GET /api/v1/documents/titles?ids=a,b: the current titles of link targets the caller can read. */
export const DocumentTitlesQuerySchema = z.object({
  ids: z
    .string()
    .transform((s) => [...new Set(s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))])
    .pipe(z.array(z.string().uuid()).min(1).max(100)),
});
export const DocumentTitleSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['page', 'file']),
  title: z.string(),
  icon: z.string().nullable(),
});
export type DocumentTitle = z.infer<typeof DocumentTitleSchema>;
/** Only readable, live documents are listed: a missing id shows as "Page unavailable". */
export const DocumentTitleListSchema = z.array(DocumentTitleSchema);

const ConnectedPageSchema = z.object({
  pageId: z.string().uuid(),
  title: z.string(),
  icon: z.string().nullable(),
  spaceId: z.string().uuid(),
  spaceName: z.string(),
});

/** GET /api/v1/pages/:id/connections: how the page connects to others, readable pages only. */
export const PageConnectionsSchema = z.object({
  /** Pages whose blocks link here (from their latest snapshot). */
  linkedFrom: z.array(ConnectedPageSchema.extend({ blockId: z.string(), excerpt: z.string() })),
  /** Document pages whose facts the routing engine wrote onto this page. */
  updatedBy: z.array(ConnectedPageSchema.extend({ blockIds: z.array(z.string()) })),
  /** For a document page: the standing pages its facts updated, with how many sections changed. */
  updated: z.array(ConnectedPageSchema.extend({ captureId: z.string().uuid(), sections: z.number().int() })),
});
export type PageConnections = z.infer<typeof PageConnectionsSchema>;

/** A comment's body: the comment editor's blocks (BlockNote JSON). Its text is at most 5,000 characters. */
export const CommentBodySchema = z.array(z.record(z.unknown())).min(1).max(100);

export const CommentSchema = z.object({
  id: z.string().uuid(),
  authorId: z.string().uuid(),
  /** The author's display name (Former member for someone who left). */
  authorName: z.string(),
  /** Null once deleted: the comment keeps its place in the thread. */
  body: CommentBodySchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
});
export type Comment = z.infer<typeof CommentSchema>;

export const CommentThreadSchema = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  /** The block the thread was started on, and its text: where it was if the comment mark is gone. */
  blockId: z.string().nullable(),
  quote: z.string().nullable(),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolved: z.boolean(),
  resolvedBy: z.string().uuid().nullable(),
  resolvedAt: z.string().nullable(),
  comments: z.array(CommentSchema),
});
export type CommentThread = z.infer<typeof CommentThreadSchema>;
export const CommentThreadListSchema = z.array(CommentThreadSchema);

export const CreateThreadRequestSchema = z.object({
  block_id: z.string().max(100).nullable().default(null),
  quote: z
    .string()
    .nullable()
    .default(null)
    .transform((q) => (q === null ? null : q.replace(/\s+/g, ' ').trim().slice(0, 200) || null)),
  body: CommentBodySchema,
});
export const CommentRequestSchema = z.object({ body: CommentBodySchema });

/** GET /api/v1/mentionable: people to mention on a page, best name match first. */
export const MentionableQuerySchema = z.object({
  page_id: z.string().uuid(),
  q: z.string().max(100).default(''),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});
export const MentionableSchema = z.object({
  userId: z.string().uuid(),
  name: z.string(),
  /** False when they can't read the page: they would not be told. */
  canRead: z.boolean(),
});
export type Mentionable = z.infer<typeof MentionableSchema>;
export const MentionableListSchema = z.array(MentionableSchema);

/** A group an editor may mention: each person in it who can read the page is told. */
export const MentionableGroupSchema = z.object({
  groupId: z.string().uuid(),
  name: z.string(),
  memberCount: z.number().int().min(0),
});
export type MentionableGroup = z.infer<typeof MentionableGroupSchema>;
export const MentionableGroupListSchema = z.array(MentionableGroupSchema);

export const NotificationKindSchema = z.enum([
  'mention',
  'comment_reply',
  'review_requested',
  'review_approved',
  'review_rejected',
  'capture_waiting',
  'credits_warning',
]);
export const NotificationSchema = z.object({
  id: z.string().uuid(),
  kind: NotificationKindSchema,
  actorName: z.string(),
  documentId: z.string().uuid().nullable(),
  documentKind: z.enum(['page', 'file']).nullable(),
  documentTitle: z.string().nullable(),
  blockId: z.string().nullable(),
  threadId: z.string().uuid().nullable(),
  captureId: z.string().uuid().nullable(),
  excerpt: z.string().nullable(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
});
export type Notification = z.infer<typeof NotificationSchema>;
/** The newest 50 the reader may still see, and how many of all those are unread. */
export const NotificationListSchema = z.object({ unread: z.number().int(), items: z.array(NotificationSchema) });
export type NotificationList = z.infer<typeof NotificationListSchema>;
/** Marks the given notifications read, or all of them when `ids` is left out. */
export const MarkNotificationsReadRequestSchema = z.object({ ids: z.array(z.string().uuid()).max(200).optional() });

/**
 * The demo content in Settings: where adding or resetting it is, whether it can be added (an empty workspace) and
 * whether it can be reset (a workspace it was added to).
 */
export const DemoSeedStatusSchema = z.object({
  state: z.enum(['idle', 'running', 'done', 'failed']),
  canSeed: z.boolean(),
  canReset: z.boolean(),
  /** Deleting the workspace removes it for good at once (a demo workspace on Free with nothing added since). */
  purgeOnDelete: z.boolean(),
  /** Why a demo workspace cannot be reset now (absent when it can, or when it holds no demo). */
  resetRefusal: z.enum(['demo_reset_paid_plan', 'demo_reset_own_pages']).optional(),
  error: z.string().optional(),
});
export type DemoSeedStatus = z.infer<typeof DemoSeedStatusSchema>;
