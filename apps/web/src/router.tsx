import {
  Link,
  Outlet,
  lazyRouteComponent,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from '@tanstack/react-router';
import { api, isUnauthenticated } from './lib/api.js';
import { collabSocket, collabUrl } from './lib/collab.js';
import { pickWorkspace, safeRedirect } from './lib/console.js';
import { accountPage } from './lib/partnerSignIn.js';
import { ME_KEY } from './lib/queries.js';
import { endSession, queryClient, setUnauthenticatedHandler, signedOutAt } from './lib/queryClient.js';
import { loadSession, saveSession, type Session } from './lib/session.js';
import { ErrorFallback } from './components/ErrorBoundary.js';
import { AcceptInvitePage } from './routes/accept-invite.js';
import { AdminLayout } from './routes/admin/layout.js';
import { GroupsPage } from './routes/admin/groups.js';
import { MembersPage } from './routes/admin/members.js';
import { RolesPage } from './routes/admin/roles.js';
import { SpacesPage } from './routes/admin/spaces.js';
import { WorkspaceSettingsPage } from './routes/admin/workspace.js';
import { UsagePage } from './routes/admin/usage.js';
import { parseFileSearch } from './lib/documentLink.js';
import { parseReviewSearch } from './lib/review.js';
import { parseSearchSearch } from './lib/search.js';
import { parsePeekSearch } from './lib/links.js';
import { parsePreviewSearch } from './lib/usePreview.js';
import { parseCommentsSearch } from './lib/comments.js';
import { WorkspaceLayout } from './routes/layout.js';
import { ReviewsPage } from './routes/reviews.js';
import { NotificationsPage } from './routes/notifications.js';
import { CapturePage } from './routes/capture.js';
import { parseCaptureSearch, parsePageCaptureSearch } from './lib/capture.js';
import { SearchPage } from './routes/search.js';
import { TrashPage } from './routes/trash.js';
import { SignInPage } from './routes/sign-in.js';
import { SignUpPage } from './routes/sign-up.js';
import { ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from './routes/email-links.js';
import { ConfirmOwnLoginPage, PartnerSignInPage, SignedOutPage } from './routes/partner-sign-in.js';
import { AccountPage } from './routes/account.js';
import { SpacePage } from './routes/space.js';
import { WorkspaceHomePage } from './routes/workspace-home.js';
import { CreateWorkspacePage } from './routes/workspaces.js';
import { OAuthAuthorizePage } from './routes/oauth-authorize.js';

// Code-based route tree. Unauthenticated visitors go to /sign-in (and come back
// afterwards); /w/$tenantSlug resolves the workspace from the URL and pins it in
// the session so every API call carries its x-tenant-id.

/** The signed-in session, or a redirect to /sign-in that remembers where the visitor was going. */
function requireSession(href: string): Session {
  const session = loadSession();
  if (!session) {
    // Let in by a partner, they have no password to sign in with.
    if (signedOutAt() === '/signed-out') throw redirect({ to: '/signed-out' });
    const target = safeRedirect(href);
    throw redirect({ to: '/sign-in', search: { redirect: target === '/' ? undefined : target } });
  }
  return session;
}

/** The user's memberships; a rejected session ends here with a redirect to /sign-in. */
async function loadMe(staleTime: number) {
  try {
    const me = await queryClient.fetchQuery({ queryKey: ME_KEY, queryFn: () => api.me(), staleTime });
    // A name changed on another device, or a new address, reaches this one.
    const session = loadSession();
    if (session && (session.user.name !== me.user.name || session.user.email !== me.user.email)) saveSession({ ...session, user: me.user });
    return me;
  } catch (err) {
    if (isUnauthenticated(err)) {
      throw redirect({ to: endSession(), search: { redirect: undefined } });
    }
    throw err;
  }
}

/** Only a string search value is a redirect target; the router keeps the rest out. */
const validateRedirectSearch = (search: Record<string, unknown>): { redirect?: string } =>
  typeof search.redirect === 'string' ? { redirect: search.redirect } : {};

function NotFound() {
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <h1 className="mb-2 text-xl font-semibold">This page isn&apos;t here, or you don&apos;t have access</h1>
      <Link to="/" className="text-sm font-medium text-accent-text underline">
        Go to Home
      </Link>
    </main>
  );
}

const rootRoute = createRootRoute({ component: Outlet });

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  validateSearch: validateRedirectSearch,
  beforeLoad: () => {
    if (loadSession()) throw redirect({ to: '/' });
  },
  component: SignInPage,
});

const signUpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-up',
  validateSearch: validateRedirectSearch,
  beforeLoad: () => {
    if (loadSession()) throw redirect({ to: '/' });
  },
  component: SignUpPage,
});

const acceptInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/accept-invite/$token',
  beforeLoad: ({ location }) => {
    requireSession(location.href);
  },
  component: AcceptInvitePage,
});

// Browser sign-in for MCP clients (OAuth): the app sends the browser here; signed-out visitors sign in first and
// come back with the query intact.
const oauthAuthorizeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/oauth/authorize',
  beforeLoad: ({ location }) => {
    requireSession(location.href);
  },
  component: OAuthAuthorizePage,
});

// Reached from a link in an email; the link itself is the proof, so no session is needed.
const verifyEmailRoute = createRoute({ getParentRoute: () => rootRoute, path: '/verify-email/$token', component: VerifyEmailPage });
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password/$token',
  component: ResetPasswordPage,
});
const forgotPasswordRoute = createRoute({ getParentRoute: () => rootRoute, path: '/forgot-password', component: ForgotPasswordPage });

// The link a partner's dashboard opens for someone of its client's, and where that session ends.
const partnerSignInRoute = createRoute({ getParentRoute: () => rootRoute, path: '/partner-sign-in', component: PartnerSignInPage });
/** The emailed link that confirms a login of their own. */
const ownLoginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/own-login', component: ConfirmOwnLoginPage });
const signedOutRoute = createRoute({ getParentRoute: () => rootRoute, path: '/signed-out', component: SignedOutPage });

const accountRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/account',
  beforeLoad: async ({ location }) => {
    requireSession(location.href);
    const page = accountPage(await loadMe(30_000));
    // Let in by a partner, with no login of their own and none on offer.
    if (page === 'none') throw redirect({ to: '/' });
    return { page };
  },
  component: AccountPage,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: async () => {
    const session = requireSession('/');
    const me = await loadMe(0);
    const first = pickWorkspace(me.memberships, session.tenantSlug);
    if (first) throw redirect({ to: '/w/$tenantSlug', params: { tenantSlug: first.tenant.slug } });
  },
  component: CreateWorkspacePage,
});

const newWorkspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/new-workspace',
  beforeLoad: async ({ location }) => {
    requireSession(location.href);
    if ((await loadMe(30_000)).partnerSignIn) throw redirect({ to: '/' });
  },
  component: () => <CreateWorkspacePage additional />,
});

const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/w/$tenantSlug',
  // Any workspace screen can show a page in the side panel, or a file over it.
  validateSearch: (search: Record<string, unknown>) => ({ ...parsePeekSearch(search), ...parsePreviewSearch(search) }),
  beforeLoad: async ({ params, location }) => {
    requireSession(location.href);
    const me = await loadMe(30_000);
    // As it is now: what was just asked may have changed the name in it.
    const session = requireSession(location.href);
    const membership = me.memberships.find((m) => m.tenant.slug === params.tenantSlug);
    if (!membership) throw redirect({ to: '/' });
    const ownLogin = me.partnerSignIn && !session.partnerSignIn ? { ownLogin: true as const } : {};
    saveSession({ ...session, ...ownLogin, tenantId: membership.tenant.id, tenantSlug: membership.tenant.slug });
    return { tenant: membership.tenant, role: membership.role, partnerSignIn: me.partnerSignIn, account: accountPage(me), maxUploadBytes: me.maxUploadBytes };
  },
  component: WorkspaceLayout,
});

const workspaceHomeRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: '/',
  component: WorkspaceHomePage,
});

const spaceRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 's/$spaceSlug',
  component: SpacePage,
});

const pageRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'p/$pageId',
  validateSearch: (search: Record<string, unknown>) => ({ ...parsePageCaptureSearch(search), ...parseCommentsSearch(search) }),
  // Start the page's metadata and the live socket on hover (or focus), so a click opens it at once.
  beforeLoad: ({ params, context }) => {
    collabSocket(collabUrl(window.location, import.meta.env.VITE_COLLAB_URL));
    void queryClient.prefetchQuery({
      queryKey: ['t', context.tenant.id, 'page', params.pageId],
      queryFn: () => api.getPage(params.pageId),
      staleTime: 15_000,
    });
  },
  // The editor and its dependencies are heavy: load them only when a page is opened.
  component: lazyRouteComponent(() => import('./routes/page.js'), 'PagePage'),
});

const fileRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'f/$fileId',
  validateSearch: parseFileSearch,
  // The file screen, its viewers and their libraries load only when a file is opened.
  component: lazyRouteComponent(() => import('./routes/file.js'), 'FilePage'),
});

const reviewsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'reviews',
  validateSearch: parseReviewSearch,
  component: ReviewsPage,
});

const notificationsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'notifications',
  component: NotificationsPage,
});

const captureRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'capture',
  validateSearch: parseCaptureSearch,
  component: CapturePage,
});

const trashRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'trash',
  component: TrashPage,
});

const searchRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'search',
  validateSearch: parseSearchSearch,
  component: SearchPage,
});

const adminRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: 'admin',
  component: AdminLayout,
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/w/$tenantSlug/admin/members', params });
  },
});

const membersRoute = createRoute({ getParentRoute: () => adminRoute, path: 'members', component: MembersPage });
const groupsRoute = createRoute({ getParentRoute: () => adminRoute, path: 'groups', component: GroupsPage });
const spacesRoute = createRoute({ getParentRoute: () => adminRoute, path: 'spaces', component: SpacesPage });
const rolesRoute = createRoute({ getParentRoute: () => adminRoute, path: 'roles', component: RolesPage });
const usageRoute = createRoute({ getParentRoute: () => adminRoute, path: 'usage', component: UsagePage });
const workspaceSettingsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'workspace',
  component: WorkspaceSettingsPage,
});
const sourcesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'sources',
  // Rarely opened: its code loads when it is.
  component: lazyRouteComponent(() => import('./routes/admin/sources.js'), 'SourcesPage'),
});

const agentsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'agents',
  component: lazyRouteComponent(() => import('./routes/admin/agents/AgentsPage.js'), 'AgentsPage'),
});

const routeTree = rootRoute.addChildren([
  signInRoute,
  signUpRoute,
  acceptInviteRoute,
  verifyEmailRoute,
  resetPasswordRoute,
  forgotPasswordRoute,
  partnerSignInRoute,
  ownLoginRoute,
  signedOutRoute,
  accountRoute,
  oauthAuthorizeRoute,
  indexRoute,
  newWorkspaceRoute,
  workspaceRoute.addChildren([
    workspaceHomeRoute,
    spaceRoute,
    pageRoute,
    fileRoute,
    reviewsRoute,
    notificationsRoute,
    captureRoute,
    searchRoute,
    trashRoute,
    adminRoute.addChildren([adminIndexRoute, membersRoute, groupsRoute, spacesRoute, sourcesRoute, agentsRoute, rolesRoute, usageRoute, workspaceSettingsRoute]),
  ]),
]);

export const router = createRouter({
  routeTree,
  // A hovered link preloads its route (and the page's metadata), before the click.
  defaultPreload: 'intent',
  defaultNotFoundComponent: NotFound,
  defaultErrorComponent: ({ error, reset }) => <ErrorFallback error={error} onRetry={reset} />,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

// A rejected token anywhere (a query, a mutation) lands here after the session is cleared.
setUnauthenticatedHandler((next) => {
  void router.navigate({ to: next, search: { redirect: undefined } });
});
