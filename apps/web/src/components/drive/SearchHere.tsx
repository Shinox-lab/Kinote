import { Link } from '@tanstack/react-router';
import { useWorkspace } from '../../lib/queries.js';
import { SearchIcon } from '../icons.js';

/** The way to search one space, in the bar of its folders. `/` in a list does the same. */
export function SearchHere({ spaceId }: { spaceId: string }) {
  const { tenant } = useWorkspace();
  return (
    <Link
      to="/w/$tenantSlug/search"
      params={{ tenantSlug: tenant.slug }}
      search={{ space: spaceId }}
      aria-label="Search this space"
      title="Search this space"
      className="flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-fg max-md:size-11 max-md:justify-center"
    >
      <SearchIcon />
      <span className="max-lg:hidden">Search this space</span>
    </Link>
  );
}
