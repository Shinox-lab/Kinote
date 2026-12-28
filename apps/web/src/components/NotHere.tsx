import { Link } from '@tanstack/react-router';
import { ApiError } from '../lib/api.js';
import { useWorkspace } from '../lib/queries.js';
import { AppTopBar } from './AppTopBar.js';
import { ErrorNote } from './ui.js';

/** What can't be shown is not there for this person, or something else went wrong: which one is the server's word. */
const isGone = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 403);

/** In place of a page, a file or a space that can't be opened. Whether it exists is not said. */
function NotHere({ what }: { what: 'page' | 'file' | 'space' }) {
  const { tenant } = useWorkspace();
  return (
    <div className="flex flex-col items-start gap-2 py-10">
      <h1 className="text-xl font-semibold">{`This ${what} isn't here, or you don't have access`}</h1>
      <p className="text-sm text-muted">It may have been deleted or moved. Someone who has access can tell you, or let you in.</p>
      <Link to="/w/$tenantSlug" params={{ tenantSlug: tenant.slug }} className="text-sm font-medium text-accent-text underline max-md:py-3">
        Go to Home
      </Link>
    </div>
  );
}

/** What to say when it did not open; null: it is not in the list of what there is. */
export function NotOpened({ what, error }: { what: 'page' | 'file' | 'space'; error: unknown }) {
  return error === null || isGone(error) ? <NotHere what={what} /> : <ErrorNote error={error} />;
}

/** A whole screen for it, with the bar, so the sidebar is in reach. */
export function DidNotOpen({ what, error }: { what: 'page' | 'file' | 'space'; error: unknown }) {
  return (
    <>
      <AppTopBar title={error === null || isGone(error) ? 'Not here' : 'Something went wrong'} />
      <NotOpened what={what} error={error} />
    </>
  );
}
