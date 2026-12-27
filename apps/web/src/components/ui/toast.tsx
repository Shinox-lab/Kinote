import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CloseIcon } from '../icons.js';

/** How long a message stays, long enough to reach Undo. */
const STAYS_MS = 10_000;

export interface Message {
  text: string;
  /** Something went wrong, or partly wrong. */
  bad?: boolean;
  action?: { label: string; run: () => void };
}
interface Toasts {
  show: (message: Message) => void;
  /** Does what the message on screen offers (Ctrl+Z); false when it offers nothing. */
  act: () => boolean;
}

const ToastContext = createContext<Toasts | null>(null);

export function useToast(): Toasts {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast outside ToastProvider');
  return value;
}

/** The one place short messages appear: the latest takes the place of the one before. It waits while it is pointed at. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [now, setNow] = useState<(Message & { id: number }) | null>(null);
  const [held, setHeld] = useState(false);
  const latest = useRef(now);
  latest.current = now;
  const count = useRef(0);

  useEffect(() => {
    if (!now || held) return;
    const timer = setTimeout(() => setNow(null), STAYS_MS);
    return () => clearTimeout(timer);
  }, [now, held]);

  const act = useCallback(() => {
    const action = latest.current?.action;
    if (!action) return false;
    latest.current = null;
    setNow(null);
    setHeld(false);
    action.run();
    return true;
  }, []);
  const value = useMemo<Toasts>(
    () => ({
      show: (message) => {
        setHeld(false);
        const next = { ...message, id: ++count.current };
        // Known at once, not when it is next drawn: Ctrl+Z may ask in between.
        latest.current = next;
        setNow(next);
      },
      act,
    }),
    [act]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* Always there, so a screen reader hears what is put in it. */}
      <div aria-live="polite" aria-label="Messages" role="region" className="pointer-events-none fixed bottom-4 left-4 z-[70] max-w-[min(26rem,calc(100vw-2rem))] print:hidden">
        {now && (
          <div
            key={now.id}
            className="toast pointer-events-auto flex items-start gap-3 rounded-lg bg-fg px-4 py-3 text-sm text-page shadow-pop"
            onPointerEnter={() => setHeld(true)}
            onPointerLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={() => setHeld(false)}
          >
            <span className="min-w-0 break-words">{now.text}</span>
            {now.action && (
              <button type="button" className="shrink-0 rounded font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-page" onClick={act}>
                {now.action.label}
              </button>
            )}
            <button type="button" aria-label="Dismiss message" className="-mr-1 mt-0.5 shrink-0 rounded opacity-70 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-page" onClick={() => setNow(null)}>
              <CloseIcon />
            </button>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
