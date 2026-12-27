import { useSyncExternalStore } from 'react';
import { exactly, when, whenInText } from '../lib/when.js';

// One clock for every time on the screen: "5 min ago" moves on while the tab stays open.
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const l of [...listeners]) l();
    }, 30_000);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearInterval(timer);
  };
}

/** The time now, to half a minute. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now);
}

/** When something was, in words; the exact time on hover. `inText` for the middle of a sentence. */
export function When({ iso, inText, className }: { iso: string; inText?: boolean; className?: string }) {
  const at = useNow();
  return (
    <time dateTime={iso} title={exactly(iso)} className={className}>
      {inText ? whenInText(iso, at) : when(iso, at)}
    </time>
  );
}
