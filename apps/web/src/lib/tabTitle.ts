import { useEffect, useRef } from 'react';

// What the browser's tab is called: the name of what is open, or of what lies on top of it.

interface Named {
  title: string | undefined;
}
const names: Named[] = [];

export function tabTitle(): string {
  const top = names.at(-1);
  return top?.title === undefined ? 'Kinote' : `${top.title.trim() || 'Untitled'} · Kinote`;
}

const show = () => {
  if (typeof document !== 'undefined') document.title = tabTitle();
};

/** Gives the tab a name until it is dropped. The last to come lies on top. */
export function nameTab(title: string | undefined): { rename: (title: string | undefined) => void; drop: () => void } {
  const mine: Named = { title };
  names.push(mine);
  show();
  return {
    rename: (next) => {
      mine.title = next;
      show();
    },
    drop: () => {
      const at = names.indexOf(mine);
      if (at >= 0) names.splice(at, 1);
      show();
    },
  };
}

/** The tab is called this while the screen is open; undefined while the name is not known. */
export function useTabTitle(title: string | undefined): void {
  const mine = useRef<ReturnType<typeof nameTab> | null>(null);
  useEffect(() => {
    mine.current = nameTab(title);
    return () => {
      mine.current?.drop();
      mine.current = null;
    };
    // Its place among the others is kept while its name changes.
  }, []);
  useEffect(() => mine.current?.rename(title), [title]);
}
