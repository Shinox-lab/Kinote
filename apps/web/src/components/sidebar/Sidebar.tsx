import { Link } from '@tanstack/react-router';
import { useNeedsPlace, useNotifications, useReviewRequests, useReviews, useWorkspace } from '../../lib/queries.js';
import { FINDER_KEYS } from '../../lib/finder.js';
import { BellIcon, CaptureIcon, HomeIcon, SearchIcon, SidebarIcon, ReviewsIcon, TrashIcon } from '../icons.js';
import { AccountRow } from './AccountRow.js';
import { ROW, ROW_ACTIVE, RowContent } from './NavRow.js';
import { SpacesSection } from './SpacesSection.js';
import { WorkspaceMenu } from './WorkspaceMenu.js';

/**
 * The one sidebar of the console: the workspace, search, reviews and notifications, the
 * spaces, and the account foot. `onCollapse` is set where the sidebar is a
 * column that can be hidden.
 */
export function Sidebar({ onCollapse }: { onCollapse?: () => void }) {
  const { tenant, partnerSignIn } = useWorkspace();
  const { data: notes } = useNotifications();
  const { data: unplaced } = useNeedsPlace();
  const waiting = (unplaced?.total ?? 0) + (unplaced?.fromCapture ?? 0);

  return (
    <div className="flex h-full flex-col gap-1 px-2 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <WorkspaceMenu />
        </div>
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Collapse sidebar"
            title="Collapse sidebar (Ctrl+\)"
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-base text-muted hover:bg-hover"
          >
            <SidebarIcon />
          </button>
        )}
      </div>

      <nav aria-label="Workspace" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <ul aria-label="Main" className="flex flex-col gap-px pt-1">
          <li>
            <Link
              to="/w/$tenantSlug"
              params={{ tenantSlug: tenant.slug }}
              className={ROW}
              activeProps={{ className: ROW_ACTIVE, 'aria-current': 'page' }}
              activeOptions={{ exact: true }}
            >
              <RowContent icon={<HomeIcon />} label="Home" count={waiting} countLabel={waiting === 1 ? 'needs a place' : 'need a place'} />
            </Link>
          </li>
          {!partnerSignIn && (
            <li>
              <Link
                to="/w/$tenantSlug/capture"
                params={{ tenantSlug: tenant.slug }}
                className={ROW}
                activeProps={{ className: ROW_ACTIVE, 'aria-current': 'page' }}
              >
                <RowContent icon={<CaptureIcon />} label="Capture" />
              </Link>
            </li>
          )}
          <li>
            <Link
              to="/w/$tenantSlug/search"
              params={{ tenantSlug: tenant.slug }}
              className={ROW}
              activeProps={{ className: ROW_ACTIVE, 'aria-current': 'page' }}
            >
              <RowContent icon={<SearchIcon />} label="Search" hint={FINDER_KEYS} />
            </Link>
          </li>
          {!partnerSignIn && <ReviewsRow />}
          <li>
            <Link
              to="/w/$tenantSlug/notifications"
              params={{ tenantSlug: tenant.slug }}
              className={ROW}
              activeProps={{ className: ROW_ACTIVE, 'aria-current': 'page' }}
            >
              <RowContent icon={<BellIcon />} label="Notifications" count={notes?.unread ?? 0} countLabel="unread" />
            </Link>
          </li>
        </ul>
        {/* Keyed by workspace: another workspace starts from its own remembered state, not this one's. */}
        <SpacesSection key={tenant.id} />
        <ul aria-label="Deleted" className="mt-3 flex flex-col">
          <li>
            <Link to="/w/$tenantSlug/trash" params={{ tenantSlug: tenant.slug }} className={ROW} activeProps={{ className: ROW_ACTIVE, 'aria-current': 'page' }}>
              <RowContent icon={<TrashIcon />} label="Trash" />
            </Link>
          </li>
        </ul>
      </nav>

      <AccountRow />
    </div>
  );
}

/** Reviews, with how many wait for the person. */
function ReviewsRow() {
  const { tenant } = useWorkspace();
  const { data: waiting } = useReviews();
  const { data: requests } = useReviewRequests();
  return (
    <li>
      <Link
        to="/w/$tenantSlug/reviews"
        params={{ tenantSlug: tenant.slug }}
        className={ROW}
        activeProps={{ className: ROW_ACTIVE, 'aria-current': 'page' }}
      >
        <RowContent icon={<ReviewsIcon />} label="Reviews" count={(waiting?.length ?? 0) + (requests?.length ?? 0)} countLabel="waiting" />
      </Link>
    </li>
  );
}
