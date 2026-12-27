import { useEffect, useState } from 'react';

/** Whether an element can be seen in the window; a missing one counts as seen. */
export function useInView(element: Element | null): boolean {
  const [seen, setSeen] = useState(true);
  useEffect(() => {
    setSeen(true);
    if (!element) return;
    // The top bar covers the first 48 px.
    const watcher = new IntersectionObserver(([entry]) => setSeen(entry!.isIntersecting), { rootMargin: '-48px 0px 0px 0px' });
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [element]);
  return seen;
}
