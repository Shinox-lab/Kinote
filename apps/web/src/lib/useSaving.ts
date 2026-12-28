import { useEffect, useRef, useState } from 'react';

/** Letters come one by one: "Saving…" stays until this long after the last of them reached the server. */
const STEADY_MS = 600;
/** The server writes a page down a second or so after the last letter; then it can say how the page stands. */
const ASK_MS = 2500;

/**
 * What typing does to what a page says of itself. `saving`: letters are on
 * their way. `behind`: the page's state is from before what was typed here,
 * so it may not be shown as it was until the server has been asked again.
 */
export function useSaving(pageId: string, unsaved: boolean, ask: () => Promise<unknown>): { saving: boolean; behind: boolean } {
  const [now, setNow] = useState({ pageId, saving: false, behind: false });
  const asks = useRef(ask);
  asks.current = ask;
  const typedIn = useRef<string | null>(null);
  useEffect(() => {
    if (unsaved) {
      typedIn.current = pageId;
      setNow({ pageId, saving: true, behind: true });
      return;
    }
    if (typedIn.current !== pageId) return;
    typedIn.current = null;
    let left = false;
    const change = (over: { saving?: boolean; behind?: boolean }) => !left && setNow((n) => (n.pageId === pageId ? { ...n, ...over } : n));
    const steady = setTimeout(() => change({ saving: false }), STEADY_MS);
    const later = setTimeout(() => void asks.current().finally(() => change({ behind: false })), ASK_MS);
    return () => {
      left = true;
      clearTimeout(steady);
      clearTimeout(later);
    };
  }, [pageId, unsaved]);
  return now.pageId === pageId ? now : { saving: unsaved, behind: unsaved };
}
