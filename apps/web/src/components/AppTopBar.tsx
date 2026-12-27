import { useLayoutEffect, type ReactNode } from 'react';
import { useTabTitle } from '../lib/tabTitle.js';
import { OpenSidebarButton } from './sidebar/OpenSidebarButton.js';
import { useShellChrome, useTopBarPresence } from './sidebar/SidebarContext.js';

/**
 * The sticky bar at the top of a screen: where you are, the one main action, and ⋯. On a phone there is room for the title
 * alone; the way up is above the title of the screen itself ({@link WayUp}). The browser's tab is called the title too.
 * It pulls up into the layout's 24px top gutter so the bar owns the top edge;
 * screens without the bar keep that breathing room. The surrounding layout owns
 * the space below the bar.
 */
export function AppTopBar({ title, crumbs, right }: { title: string; crumbs?: ReactNode; right?: ReactNode }) {
  useTabTitle(title);
  const { column } = useShellChrome();
  const setTopBar = useTopBarPresence();

  // The shell must not float a second open-sidebar control above this bar.
  useLayoutEffect(() => {
    setTopBar(true);
    return () => setTopBar(false);
  }, [setTopBar]);

  return (
    <header
      role="banner"
      className="sticky top-0 z-20 -mt-6 flex h-12 items-center gap-3 border-b border-line bg-page md:h-11"
    >
      {!column && <OpenSidebarButton />}
      <div className="min-w-0 flex-1">
        {crumbs && <div className="max-md:hidden">{crumbs}</div>}
        <span data-bar-title className={`block truncate text-sm font-medium text-fg ${crumbs ? 'md:hidden' : ''}`}>
          {title}
        </span>
      </div>
      {right && <div className="flex shrink-0 items-center gap-2 max-md:gap-1">{right}</div>}
    </header>
  );
}
