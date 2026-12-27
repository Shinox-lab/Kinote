import {
  AcceptInvitationResponseSchema,
  CaptureChangeListSchema,
  CaptureDetailSchema,
  CaptureListSchema,
  CaptureSummarySchema,
  FactStatusSchema,
  MediaUrlSchema,
  MoveChangeResponseSchema,
  NeedsHomeListSchema,
  NeedsHomeDocumentListSchema,
  SuggestionListSchema,
  SuggestionSummarySchema,
  UndoChangesResponseSchema,
  AskResponseSchema,
  AuthResponseSchema,
  ChunkInspectorSchema,
  CreateSourceTokenResponseSchema,
  BlockDiffSchema,
  DrawingSceneSchema,
  CollabTokenResponseSchema,
  EDITOR_FORMAT,
  FindResponseSchema,
  type FindQuery,
  UsedOnResponseSchema,
  CreateTenantResponseSchema,
  DocumentSummarySchema,
  FileDetailsSchema,
  FileVersionListSchema,
  ERROR_SENTENCES,
  GrantListSchema,
  GroupListSchema,
  GroupMemberListSchema,
  GroupMemberResponseSchema,
  GroupSchema,
  InviteMemberResponseSchema,
  MeResponseSchema,
  UpdateMeResponseSchema,
  type UpdateMeRequest,
  MemberListSchema,
  PendingInvitationListSchema,
  DemoSeedStatusSchema,
  MemberSchema,
  PageDetailsSchema,
  CollectionSchema,
  CollectionRowsSchema,
  CollectionPickListSchema,
  FieldDefSchema,
  FieldUsageSchema,
  PageFieldsSchema,
  PageSummarySchema,
  RecentResponseSchema,
  LinkTargetListSchema,
  DocumentTitleListSchema,
  PageConnectionsSchema,
  CommentThreadSchema,
  CommentThreadListSchema,
  MentionableListSchema,
  AttentionListSchema,
  MentionableGroupListSchema,
  NotificationListSchema,
  UsageSummarySchema,
  RetryVersionResponseSchema,
  ReviewListSchema,
  ReviewRequestListSchema,
  UpdatesResponseSchema,
  SearchResponseSchema,
  SourceListSchema,
  AgentListSchema,
  AgentSettingsSchema,
  StopAgentResponseSchema,
  StopPreviewSchema,
  AgentSchema,
  AgentTokenSchema,
  IssueAgentTokenResponseSchema,
  SourceSchema,
  SourceTokenSchema,
  RevokeSourceTokensResponseSchema,
  UploadFileResponseSchema,
  ContentsResponseSchema,
  MoveContentsResponseSchema,
  NeedsPlaceResponseSchema,
  TrashContentsResponseSchema,
  TrashResponseSchema,
  RestoreContentsResponseSchema,
  ZipLinkSchema,
  VersionTextSchema,
  SpaceListSchema,
  SpaceResponseSchema,
  SpaceSchema,
  TreeResponseSchema,
  UpsertGrantResponseSchema,
  VersionDetailSchema,
  VersionListSchema,
  VersionSummarySchema,
  type AcceptInvitationRequest,
  type Choice,
  type ViewFilter,
  type ViewSort,
  type FieldOptions,
  type FieldType,
  type AddGroupMemberRequest,
  type ApproveVersionRequest,
  type AskRequest,
  type CreateGroupRequest,
  type CreatePageRequest,
  type CreateSourceRequest,
  type CreateAgentRequest,
  type UpdateAgentRequest,
  type IssueAgentTokenRequest,
  type CreateSourceTokenRequest,
  type MoveFileRequest,
  type UpdateSourceRequest,
  type CreateSpaceRequest,
  type OwnLoginRequest,
  type CreateTenantRequest,
  type InviteMemberRequest,
  type MovePageRequest,
  type RejectVersionRequest,
  type SearchRequest,
  type SignInRequest,
  type SignUpRequest,
  type UpdateMemberRoleRequest,
  type UpdatePageRequest,
  type UpdateSpaceSettings,
  type UpsertSpaceGrant,
  AuthConfigSchema,
  InvitationPreviewSchema,
  SignUpPendingSchema,
  type ChangePasswordRequest,
  type PasswordResetConfirm,
  type VerifyEmailRequest,
  OAuthAuthorizeCheckSchema,
  OAuthDecisionResponseSchema,
  type OAuthAuthorizeParams,
  type OAuthDecision,
  ExportSchema,
  ExportListSchema,
  ExportLinkSchema,
} from '@kinote/contracts';
import { z } from 'zod';
import { loadSession } from './session.js';

// Typed client for the Kinote API: every reply is checked against its
// contract schema. Request bodies are snake_case, replies camelCase. Framework
// free, so the console (or a test) can use it as is.

/** What the client needs of a Zod schema (any `ZodType` fits). */
export interface ReplySchema<T> {
  safeParse(data: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; code: string }> } };
}

const NO_CONTENT: ReplySchema<undefined> = {
  safeParse: () => ({ success: true, data: undefined }),
};

/** An error answer of the API: `code` is the contract code, `message` its contract sentence. */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  /** Where to upgrade, when the server named it (credits_exhausted, free_workspace_limit). */
  readonly billingUrl?: string;

  constructor(code: string, status = 0, message?: string, extra: { billingUrl?: string } = {}) {
    super(message ?? errorSentence(code));
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    if (extra.billingUrl) this.billingUrl = extra.billingUrl;
  }
}

const GENERIC_SENTENCE = 'Something went wrong. Please try again.';

/** The code of an ApiError for a request that never got an answer (offline, refused, DNS). */
export const NETWORK_ERROR = 'network_error';
const NETWORK_SENTENCE = 'Could not reach the server. Check your connection and try again.';

/** Sentences the console says in its own words. The shared ones are also what agents read, and stay as they are. */
const OWN_SENTENCES: Record<string, string> = {
  managed_by_source: 'A source keeps this file up to date, so change it there.',
  document_not_found: 'This page or file could not be found.',
  slug_taken: 'That address is already used by another page here.',
  no_changes: 'Nothing has changed since the latest version.',
  has_children: 'Move or delete what is in it first.',
  page_archived: 'This page is in Trash. Restore it before you change it.',
  file_text_too_large: 'This file has more text than search can read.',
  quota_exceeded: 'This workspace has reached its limit for this month, so new files are not read for now.',
  embedding_unavailable: "Search can't be updated just now. Kinote tries again by itself.",
  extractor_unavailable: "Files can't be read just now. Kinote tries again by itself.",
  collection_in_inbox: "A page without a place can't be a collection. Move it to a space first.",
  file_too_large: 'This file is larger than this Kinote accepts.',
  unsupported_file_type: "Kinote can't read this type of file, or what is in it doesn't match its name.",
};

/** The contract sentence for an error code; a generic sentence (never the code itself) for an unknown one. */
export function errorSentence(code: string): string {
  if (code === NETWORK_ERROR) return NETWORK_SENTENCE;
  if (Object.hasOwn(OWN_SENTENCES, code)) return OWN_SENTENCES[code]!;
  return Object.hasOwn(ERROR_SENTENCES, code)
    ? ERROR_SENTENCES[code as keyof typeof ERROR_SENTENCES]
    : GENERIC_SENTENCE;
}

/** What to show for any thrown value: the sentence of an ApiError's code, a generic sentence for anything else. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError && (err.code === 'credits_exhausted' || err.code === 'limit_reached')) return err.message;
  return errorSentence(err instanceof ApiError ? err.code : '');
}

/** True when the API says the session is missing or no longer valid. */
export function isUnauthenticated(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'unauthenticated';
}

let apiBase = '';

/** `path` on the API's origin (for links the browser opens itself). */
export function apiUrl(path: string): string {
  return `${apiBase}${path}`;
}

/** Where the API lives; the default is the page's own origin. */
export function setApiBase(base: string): void {
  apiBase = base;
}

/** The headers that say who is asking, and in which workspace. */
export function sessionHeaders(): Record<string, string> {
  const current = loadSession();
  if (!current) return {};
  return { authorization: `Bearer ${current.token}`, ...(current.tenantId ? { 'x-tenant-id': current.tenantId } : {}) };
}

/** The error an answer that is not ok stands for. */
export function refusal(status: number, body: unknown): ApiError {
  const { error, message, billingUrl } = (typeof body === 'object' && body !== null ? body : {}) as { error?: unknown; message?: unknown; billingUrl?: unknown };
  const code = typeof error === 'string' ? error : 'internal_error';
  // These sentences hold what only the server knows: the renewal date, the limit that was met.
  const said = (code === 'credits_exhausted' || code === 'limit_reached') && typeof message === 'string' ? message : undefined;
  return new ApiError(code, status, said, typeof billingUrl === 'string' ? { billingUrl } : {});
}

// --- Request ------------------------------------------------------------------

/**
 * Calls the API and returns the reply parsed with `schema`. An error body
 * `{ error: code }` throws ApiError(code); a reply the schema rejects throws a
 * plain Error naming the offending paths (never the values).
 */
export async function request<T>(
  path: string,
  schema: ReplySchema<T>,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(sessionHeaders())) headers.set(name, value);
  // A FormData body carries its own multipart boundary: the browser sets the header.
  if (init.body !== undefined && init.body !== null && !(init.body instanceof FormData) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(`${apiBase}${path}`, { ...init, headers });
  } catch {
    // fetch rejects with a TypeError whose text is browser-specific; show none of it.
    throw new ApiError(NETWORK_ERROR);
  }
  if (!res.ok) throw refusal(res.status, await res.json().catch(() => null));

  const data: unknown = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.code}`)
      .join('; ');
    throw new Error(`Unexpected reply from ${path} (${issues})`);
  }
  return parsed.data;
}

/** The bytes of an authenticated GET (a file); an error answer throws like `request` does. */
export async function fetchBytes(path: string): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}${path}`, { headers: sessionHeaders() });
  } catch {
    throw new ApiError(NETWORK_ERROR);
  }
  if (!res.ok) throw refusal(res.status, await res.json().catch(() => null));
  return { bytes: await res.arrayBuffer(), mimeType: res.headers.get('content-type') ?? 'application/octet-stream' };
}

const e = encodeURIComponent;
/** `?space_id=…&agent=…`, either or both, or nothing. */
const reviewQuery = (spaceId?: string, agentId?: string) => {
  const q = new URLSearchParams();
  if (spaceId) q.set('space_id', spaceId);
  if (agentId) q.set('agent', agentId);
  const s = q.toString();
  return s ? `?${s}` : '';
};
const send = (method: 'POST' | 'PATCH', body?: unknown): RequestInit =>
  body === undefined ? { method } : { method, body: JSON.stringify(body) };
const del: RequestInit = { method: 'DELETE' };

/** One thin wrapper per route the console uses. */
export const api = {
  // Auth
  /** A session, or (when the server verifies email) `{ checkEmail: true }`. */
  signUp: (body: SignUpRequest) =>
    request('/api/v1/auth/sign-up', z.union([AuthResponseSchema, SignUpPendingSchema]), send('POST', body)),
  verifyEmail: (body: VerifyEmailRequest) => request('/api/v1/auth/verify', AuthResponseSchema, send('POST', body)),
  resendVerification: () => request('/api/v1/auth/verify/resend', NO_CONTENT, send('POST')),
  requestPasswordReset: (email: string) =>
    request('/api/v1/auth/password-reset/request', NO_CONTENT, send('POST', { email })),
  confirmPasswordReset: (body: PasswordResetConfirm) =>
    request('/api/v1/auth/password-reset/confirm', AuthResponseSchema, send('POST', body)),
  changePassword: (body: ChangePasswordRequest) => request('/api/v1/auth/password', NO_CONTENT, send('POST', body)),
  signOutAll: () => request('/api/v1/auth/sign-out-all', NO_CONTENT, send('POST')),
  signIn: (body: SignInRequest) => request('/api/v1/auth/sign-in', AuthResponseSchema, send('POST', body)),
  partnerSignIn: (token: string) => request('/api/v1/auth/partner-sign-in', AuthResponseSchema, send('POST', { token })),
  askOwnLogin: (body: OwnLoginRequest) => request('/api/v1/auth/own-login', SignUpPendingSchema, send('POST', body)),
  confirmOwnLogin: (body: VerifyEmailRequest) => request('/api/v1/auth/own-login/confirm', AuthResponseSchema, send('POST', body)),
  signOut: () => request('/api/v1/auth/sign-out', NO_CONTENT, send('POST')),
  authConfig: () => request('/api/v1/auth/config', AuthConfigSchema),
  previewInvitation: (token: string) =>
    request('/api/v1/auth/invitation', InvitationPreviewSchema, send('POST', { token })),
  me: () => request('/api/v1/me', MeResponseSchema),
  updateMe: (body: UpdateMeRequest) => request('/api/v1/me', UpdateMeResponseSchema, send('PATCH', body)),
  createTenant: (body: CreateTenantRequest) =>
    request('/api/v1/tenants', CreateTenantResponseSchema, send('POST', body)),
  listInvitations: () => request('/api/v1/invitations', PendingInvitationListSchema),
  revokeInvitation: (id: string) => request(`/api/v1/invitations/${e(id)}`, NO_CONTENT, del),
  invite: (body: InviteMemberRequest) =>
    request('/api/v1/invitations', InviteMemberResponseSchema, send('POST', body)),
  acceptInvitation: (body: AcceptInvitationRequest) =>
    request('/api/v1/invitations/accept', AcceptInvitationResponseSchema, send('POST', body)),

  // Spaces
  listSpaces: () => request('/api/v1/spaces', SpaceListSchema),
  listArchivedSpaces: () => request('/api/v1/spaces?archived=true', SpaceListSchema),
  createSpace: (body: CreateSpaceRequest) => request('/api/v1/spaces', SpaceResponseSchema, send('POST', body)),
  getSpace: (id: string) => request(`/api/v1/spaces/${e(id)}`, SpaceResponseSchema),
  updateSpace: (id: string, body: UpdateSpaceSettings) =>
    request(`/api/v1/spaces/${e(id)}`, SpaceSchema, send('PATCH', body)),
  restoreSpace: (id: string) => request(`/api/v1/spaces/${e(id)}/restore`, SpaceResponseSchema, send('POST')),
  archiveSpace: (id: string) => request(`/api/v1/spaces/${e(id)}/archive`, SpaceResponseSchema, send('POST')),
  spaceTree: (id: string) => request(`/api/v1/spaces/${e(id)}/tree`, TreeResponseSchema),

  // Space grants
  listGrants: (spaceId: string) => request(`/api/v1/spaces/${e(spaceId)}/grants`, GrantListSchema),
  upsertGrant: (spaceId: string, body: UpsertSpaceGrant) =>
    request(`/api/v1/spaces/${e(spaceId)}/grants`, UpsertGrantResponseSchema, send('POST', body)),
  deleteGrant: (spaceId: string, principalType: string, principalId: string) =>
    request(`/api/v1/spaces/${e(spaceId)}/grants/${e(principalType)}/${e(principalId)}`, NO_CONTENT, del),

  // Members and groups
  listMembers: () => request('/api/v1/members', MemberListSchema),
  changeMemberRole: (userId: string, body: UpdateMemberRoleRequest) =>
    request(`/api/v1/members/${e(userId)}`, MemberSchema, send('PATCH', body)),
  demoSeedStatus: () => request('/api/v1/demo-seed', DemoSeedStatusSchema),
  startDemoSeed: () => request('/api/v1/demo-seed', DemoSeedStatusSchema, send('POST')),
  resetDemoSeed: () => request('/api/v1/demo-seed/reset', DemoSeedStatusSchema, send('POST')),
  leaveWorkspace: () => request('/api/v1/members/me', NO_CONTENT, del),
  deleteWorkspace: () => request('/api/v1/tenant', NO_CONTENT, del),
  /** Starts a whole-workspace export, or returns the one already queued or running. */
  startExport: () => request('/api/v1/exports', ExportSchema, send('POST')),
  listExports: () => request('/api/v1/exports', ExportListSchema).then((r) => r.exports),
  /** A signed link to a ready export's zip: navigate to it, and the browser streams the zip to disk. */
  exportLink: (id: string) => request(`/api/v1/exports/${e(id)}/link`, ExportLinkSchema, send('POST')),
  removeMember: (userId: string) => request(`/api/v1/members/${e(userId)}`, NO_CONTENT, del),
  listGroups: () => request('/api/v1/groups', GroupListSchema),
  groupMembers: (groupId: string) => request(`/api/v1/groups/${e(groupId)}/members`, GroupMemberListSchema),
  createGroup: (body: CreateGroupRequest) => request('/api/v1/groups', GroupSchema, send('POST', body)),
  addGroupMember: (groupId: string, body: AddGroupMemberRequest) =>
    request(`/api/v1/groups/${e(groupId)}/members`, GroupMemberResponseSchema, send('POST', body)),
  removeGroupMember: (groupId: string, principalType: string, principalId: string) =>
    request(`/api/v1/groups/${e(groupId)}/members/${e(principalType)}/${e(principalId)}`, NO_CONTENT, del),

  // Pages
  createPage: (body: CreatePageRequest) => request('/api/v1/pages', PageSummarySchema, send('POST', body)),
  getPage: (id: string) => request(`/api/v1/pages/${e(id)}?meta=1`, PageDetailsSchema),

  // Collections and their fields
  createCollection: (pageId: string) => request(`/api/v1/pages/${e(pageId)}/collection`, CollectionSchema, send('POST')),
  removeCollection: (pageId: string) => request(`/api/v1/pages/${e(pageId)}/collection`, NO_CONTENT, del),
  getCollection: (id: string) => request(`/api/v1/collections/${e(id)}`, CollectionSchema),
  addField: (collectionId: string, body: { name: string; type: FieldType; options?: FieldOptions }) =>
    request(`/api/v1/collections/${e(collectionId)}/fields`, FieldDefSchema, send('POST', body)),
  updateField: (
    collectionId: string,
    fieldId: string,
    body: {
      name?: string;
      options?: FieldOptions;
      after?: string | null;
      add_choice?: { name: string; color: Choice['color'] };
      remove_choice?: string;
    }
  ) =>
    request(`/api/v1/collections/${e(collectionId)}/fields/${e(fieldId)}`, FieldDefSchema, send('PATCH', body)),
  removeField: (collectionId: string, fieldId: string) =>
    request(`/api/v1/collections/${e(collectionId)}/fields/${e(fieldId)}`, NO_CONTENT, del),
  fieldUsage: (collectionId: string, fieldId: string, choice?: string) =>
    request(
      `/api/v1/collections/${e(collectionId)}/fields/${e(fieldId)}/usage${choice ? `?choice=${e(choice)}` : ''}`,
      FieldUsageSchema
    ),
  collectionRows: (collectionId: string, body: { filters: ViewFilter[]; sorts: ViewSort[]; today?: string }) =>
    request(`/api/v1/collections/${e(collectionId)}/rows`, CollectionRowsSchema, send('POST', body)),
  listCollections: (q: string) => request(`/api/v1/collections?q=${e(q)}`, CollectionPickListSchema),
  setPageFields: (pageId: string, values: Record<string, unknown>) =>
    request(`/api/v1/pages/${e(pageId)}/fields`, PageFieldsSchema, send('PATCH', values)),
  movePage: (id: string, body: MovePageRequest) =>
    request(`/api/v1/pages/${e(id)}/move`, DocumentSummarySchema, send('POST', body)),
  updatePage: (id: string, body: UpdatePageRequest) =>
    request(`/api/v1/pages/${e(id)}`, DocumentSummarySchema, send('PATCH', body)),
  renamePage: (id: string, title: string) =>
    request(`/api/v1/pages/${e(id)}`, DocumentSummarySchema, send('PATCH', { title })),
  archivePage: (id: string) => request(`/api/v1/pages/${e(id)}/archive`, DocumentSummarySchema, send('POST')),
  restorePage: (id: string) => request(`/api/v1/pages/${e(id)}/restore`, DocumentSummarySchema, send('POST')),
  withdrawPage: (id: string) => request(`/api/v1/pages/${e(id)}/withdraw`, DocumentSummarySchema, send('POST')),
  collabToken: (id: string) =>
    request(`/api/v1/pages/${e(id)}/collab-token`, CollabTokenResponseSchema, send('POST', { format: EDITOR_FORMAT })),
  snapshot: (id: string) => request(`/api/v1/pages/${e(id)}/snapshot`, VersionSummarySchema, send('POST')),

  // Versions, diffs and review
  listVersions: (pageId: string) => request(`/api/v1/pages/${e(pageId)}/versions`, VersionListSchema),
  getVersion: (id: string) => request(`/api/v1/versions/${e(id)}`, VersionDetailSchema),
  versionDiff: (id: string) => request(`/api/v1/versions/${e(id)}/diff`, BlockDiffSchema),
  pageChanges: (pageId: string) => request(`/api/v1/pages/${e(pageId)}/changes`, BlockDiffSchema),
  getDrawing: (pageId: string, drawingId: string, version: number | null) =>
    request(
      `/api/v1/pages/${e(pageId)}/drawings/${e(drawingId)}${version === null ? '' : `?version=${version}`}`,
      DrawingSceneSchema
    ),
  compareVersions: (pageId: string, from: number, to: number) =>
    request(`/api/v1/pages/${e(pageId)}/compare?from=${from}&to=${to}`, BlockDiffSchema),
  restoreVersion: (pageId: string, n: number) =>
    request(`/api/v1/pages/${e(pageId)}/versions/${n}/restore`, VersionSummarySchema, send('POST')),
  reviewQueue: (spaceId?: string, agentId?: string) => request(`/api/v1/reviews${reviewQuery(spaceId, agentId)}`, ReviewListSchema),
  reviewRequests: (spaceId?: string, agentId?: string) =>
    request(`/api/v1/reviews/requests${reviewQuery(spaceId, agentId)}`, ReviewRequestListSchema),
  updates: (limit = 8) => request(`/api/v1/updates?limit=${limit}`, UpdatesResponseSchema),
  attention: () => request('/api/v1/attention', AttentionListSchema),
  recent: (limit = 3) => request(`/api/v1/recent?limit=${limit}`, RecentResponseSchema),

  // Links
  find: (q: { q: string; type: FindQuery['type'] }) => request(`/api/v1/find?q=${e(q.q)}&type=${q.type ?? 'any'}`, FindResponseSchema),
  linkTargets: (q: string) => request(`/api/v1/link-targets?q=${e(q)}`, LinkTargetListSchema),
  documentTitles: (ids: string[]) => request(`/api/v1/documents/titles?ids=${ids.map(e).join(',')}`, DocumentTitleListSchema),
  pageConnections: (pageId: string) => request(`/api/v1/pages/${e(pageId)}/connections`, PageConnectionsSchema),

  // Comments, mentions and notifications
  pageThreads: (pageId: string) => request(`/api/v1/pages/${e(pageId)}/threads`, CommentThreadListSchema),
  createThread: (pageId: string, body: { block_id: string | null; quote: string | null; body: unknown[] }) =>
    request(`/api/v1/pages/${e(pageId)}/threads`, CommentThreadSchema, send('POST', body)),
  replyToThread: (threadId: string, body: unknown[]) =>
    request(`/api/v1/threads/${e(threadId)}/comments`, CommentThreadSchema, send('POST', { body })),
  updateComment: (commentId: string, body: unknown[]) =>
    request(`/api/v1/comments/${e(commentId)}`, CommentThreadSchema, send('PATCH', { body })),
  deleteComment: (commentId: string) => request(`/api/v1/comments/${e(commentId)}`, NO_CONTENT, del),
  deleteThread: (threadId: string) => request(`/api/v1/threads/${e(threadId)}`, NO_CONTENT, del),
  resolveThread: (threadId: string) => request(`/api/v1/threads/${e(threadId)}/resolve`, CommentThreadSchema, send('POST')),
  unresolveThread: (threadId: string) =>
    request(`/api/v1/threads/${e(threadId)}/unresolve`, CommentThreadSchema, send('POST')),
  mentionable: (pageId: string, q: string) =>
    request(`/api/v1/mentionable?page_id=${e(pageId)}&q=${e(q)}`, MentionableListSchema),
  mentionableGroups: (pageId: string, q: string) =>
    request(`/api/v1/mentionable/groups?page_id=${e(pageId)}&q=${e(q)}`, MentionableGroupListSchema),
  notifications: () => request('/api/v1/notifications', NotificationListSchema),
  usage: () => request('/api/v1/usage', UsageSummarySchema),
  markNotificationsRead: (ids?: string[]) =>
    request('/api/v1/notifications/read', NO_CONTENT, send('POST', ids ? { ids } : {})),
  approveVersion: (id: string, body: ApproveVersionRequest = {}) =>
    request(`/api/v1/versions/${e(id)}/approve`, VersionSummarySchema, send('POST', body)),
  rejectVersion: (id: string, body: RejectVersionRequest) =>
    request(`/api/v1/versions/${e(id)}/reject`, VersionSummarySchema, send('POST', body)),
  retryVersion: (id: string) =>
    request(`/api/v1/versions/${e(id)}/retry`, RetryVersionResponseSchema, send('POST')),

  // Files
  getFile: (id: string) => request(`/api/v1/files/${e(id)}`, FileDetailsSchema),
  fileVersions: (id: string) => request(`/api/v1/files/${e(id)}/versions`, FileVersionListSchema),
  contents: (spaceId: string, parentId: string | null) =>
    request(`/api/v1/spaces/${e(spaceId)}/contents${parentId ? `?parent=${e(parentId)}` : ''}`, ContentsResponseSchema),
  needsPlace: () => request('/api/v1/needs-place', NeedsPlaceResponseSchema),
  createFolder: (body: { space_id: string; parent_id: string | null; name: string; client_ref?: string }) =>
    request('/api/v1/contents/folders', DocumentSummarySchema, send('POST', body)),
  moveContents: (ids: string[], to: { spaceId: string; parentId: string | null }) =>
    request('/api/v1/contents/move', MoveContentsResponseSchema, send('POST', { ids, target_space_id: to.spaceId, target_parent_id: to.parentId })),
  trashContents: (ids: string[]) => request('/api/v1/contents/trash', TrashContentsResponseSchema, send('POST', { ids })),
  usedOn: (ids: string[]) => request('/api/v1/contents/used-on', UsedOnResponseSchema, send('POST', { ids })),
  trash: (q: string) => request(`/api/v1/trash${q ? `?q=${e(q)}` : ''}`, TrashResponseSchema),
  restoreContents: (ids: string[]) => request('/api/v1/trash/restore', RestoreContentsResponseSchema, send('POST', { ids })),
  zipLink: (ids: string[]) => request('/api/v1/contents/zip', ZipLinkSchema, send('POST', { ids })),
  restoreFileVersion: (id: string, n: number) =>
    request(`/api/v1/files/${e(id)}/versions/${n}/restore`, UploadFileResponseSchema, send('POST')),
  uploadFile: (form: FormData) =>
    request('/api/v1/files', UploadFileResponseSchema, { method: 'POST', body: form }),
  replaceFile: (id: string, form: FormData) =>
    request(`/api/v1/files/${e(id)}/versions`, UploadFileResponseSchema, { method: 'POST', body: form }),
  moveFile: (id: string, body: MoveFileRequest) =>
    request(`/api/v1/files/${e(id)}/move`, DocumentSummarySchema, send('POST', body)),
  renameFile: (id: string, title: string) =>
    request(`/api/v1/files/${e(id)}`, DocumentSummarySchema, send('PATCH', { title })),
  withdrawFile: (id: string) => request(`/api/v1/files/${e(id)}/withdraw`, DocumentSummarySchema, send('POST')),
  archiveFile: (id: string) => request(`/api/v1/files/${e(id)}/archive`, DocumentSummarySchema, send('POST')),
  restoreFile: (id: string) => request(`/api/v1/files/${e(id)}/restore`, DocumentSummarySchema, send('POST')),
  dismissRemoval: (id: string) =>
    request(`/api/v1/files/${e(id)}/dismiss-removal`, DocumentSummarySchema, send('POST')),
  versionText: (id: string) => request(`/api/v1/versions/${e(id)}/text`, VersionTextSchema),
  versionChunks: (id: string) => request(`/api/v1/versions/${e(id)}/chunks`, ChunkInspectorSchema),
  versionFile: (id: string) => fetchBytes(`/api/v1/versions/${e(id)}/file`),
  versionThumbnail: (id: string, size: 320 | 640) => fetchBytes(`/api/v1/versions/${e(id)}/thumbnail?size=${size}`),
  mediaUrl: (id: string) => request(`/api/v1/versions/${e(id)}/media-url`, MediaUrlSchema, send('POST')),

  // Agents (admin)
  listAgents: () => request('/api/v1/agents', AgentListSchema),
  stopAgent: (id: string, since: string) => request(`/api/v1/agents/${e(id)}/stop`, StopAgentResponseSchema, send('POST', { since })),
  stopPreview: (id: string, since: string) => request(`/api/v1/agents/${e(id)}/stop-preview?since=${e(since)}`, StopPreviewSchema),
  agentSettings: () => request('/api/v1/agents/settings', AgentSettingsSchema),
  updateAgentSettings: (body: { agents_may_answer: boolean }) =>
    request('/api/v1/agents/settings', AgentSettingsSchema, send('PATCH', body)),
  createAgent: (body: CreateAgentRequest) => request('/api/v1/agents', AgentSchema, send('POST', body)),
  updateAgent: (id: string, body: UpdateAgentRequest) => request(`/api/v1/agents/${e(id)}`, AgentSchema, send('PATCH', body)),
  issueAgentToken: (id: string, body: IssueAgentTokenRequest) =>
    request(`/api/v1/agents/${e(id)}/tokens`, IssueAgentTokenResponseSchema, send('POST', body)),
  revokeAgentToken: (id: string, tokenId: string) =>
    request(`/api/v1/agents/${e(id)}/tokens/${e(tokenId)}`, AgentTokenSchema, del),

  // Browser sign-in for MCP clients: what the sign-in page shows, and the member's answer in the workspace picked.
  oauthCheck: (params: OAuthAuthorizeParams) =>
    request(`/api/v1/oauth/authorize?${new URLSearchParams(params as Record<string, string>)}`, OAuthAuthorizeCheckSchema),
  oauthDecide: (params: OAuthAuthorizeParams, decision: OAuthDecision) =>
    request('/api/v1/oauth/authorize', OAuthDecisionResponseSchema, send('POST', { ...params, ...decision })),

  // Sources (admin)
  listSources: () => request('/api/v1/sources', SourceListSchema),
  createSource: (body: CreateSourceRequest) => request('/api/v1/sources', SourceSchema, send('POST', body)),
  updateSource: (id: string, body: UpdateSourceRequest) =>
    request(`/api/v1/sources/${e(id)}`, SourceSchema, send('PATCH', body)),
  issueSourceToken: (id: string, body: CreateSourceTokenRequest) =>
    request(`/api/v1/sources/${e(id)}/tokens`, CreateSourceTokenResponseSchema, send('POST', body)),
  revokeSourceToken: (id: string, tokenId: string) =>
    request(`/api/v1/sources/${e(id)}/tokens/${e(tokenId)}`, SourceTokenSchema, del),
  revokeTokensMadeBy: (userId: string) =>
    request('/api/v1/source-tokens/revoke', RevokeSourceTokensResponseSchema, send('POST', { created_by: userId })),

  // Captures (the routing engine)
  createCapture: (body: {
    text: string;
    file_id?: string;
    scope_space_id?: string;
    scope_page_id?: string;
    shape?: 'auto' | 'document' | 'updates';
  }) =>
    request('/api/v1/captures', CaptureSummarySchema, send('POST', body)),
  listCaptures: () => request('/api/v1/captures', CaptureListSchema),
  getCapture: (id: string) => request(`/api/v1/captures/${e(id)}`, CaptureDetailSchema),
  answerCapture: (id: string, body: { message_id: string; choice: string }) =>
    request(`/api/v1/captures/${e(id)}/answer`, CaptureDetailSchema, send('POST', body)),
  undoCapture: (id: string) => request(`/api/v1/captures/${e(id)}/undo`, UndoChangesResponseSchema, send('POST')),
  undoChange: (id: string) => request(`/api/v1/capture-changes/${e(id)}/undo`, UndoChangesResponseSchema, send('POST')),
  moveChange: (id: string, body: { target_page_id: string }) =>
    request(`/api/v1/capture-changes/${e(id)}/move`, MoveChangeResponseSchema, send('POST', body)),
  pageCaptureChanges: (pageId: string, captureId: string) =>
    request(`/api/v1/pages/${e(pageId)}/capture-changes?capture=${e(captureId)}`, CaptureChangeListSchema),
  needsHome: () => request('/api/v1/needs-home', NeedsHomeListSchema),
  needsHomeDocuments: () => request('/api/v1/needs-home/documents', NeedsHomeDocumentListSchema),
  placeDocument: (id: string, body: { parent_page_id?: string; space_id?: string; title?: string }) =>
    request(`/api/v1/captures/${e(id)}/document/place`, CaptureSummarySchema, send('POST', body)),
  routeAsUpdates: (id: string) => request(`/api/v1/captures/${e(id)}/document/as-updates`, CaptureSummarySchema, send('POST')),
  moveDocument: (id: string, body: { parent_page_id: string }) =>
    request(`/api/v1/captures/${e(id)}/document/move`, CaptureSummarySchema, send('POST', body)),
  placeFact: (id: string, body: { document_id: string }) =>
    request(`/api/v1/capture-facts/${e(id)}/place`, FactStatusSchema, send('POST', body)),
  dismissFact: (id: string) => request(`/api/v1/capture-facts/${e(id)}/dismiss`, FactStatusSchema, send('POST')),
  pageSuggestions: (pageId: string) => request(`/api/v1/pages/${e(pageId)}/suggestions`, SuggestionListSchema),
  acceptSuggestion: (id: string) => request(`/api/v1/suggestions/${e(id)}/accept`, SuggestionSummarySchema, send('POST')),
  declineSuggestion: (id: string) => request(`/api/v1/suggestions/${e(id)}/decline`, SuggestionSummarySchema, send('POST')),

  // Search and ask
  search: (body: SearchRequest) => request('/api/v1/search', SearchResponseSchema, send('POST', body)),
  ask: (body: AskRequest) => request('/api/v1/ask', AskResponseSchema, send('POST', body)),
};
