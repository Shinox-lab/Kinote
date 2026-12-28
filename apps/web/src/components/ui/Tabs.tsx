import { useRef, type KeyboardEvent } from 'react';

/** A row of tabs: the arrows, Home and End move between them. `quiet` is for tabs inside a tab. */
export function Tabs<T extends string>({ label, id, tabs, tab, onTab, quiet }: { label: string; id: string; tabs: readonly { value: T; label: string }[]; tab: T; onTab: (tab: T) => void; quiet?: boolean }) {
  const buttons = useRef(new Map<T, HTMLButtonElement>());
  const onKeyDown = (e: KeyboardEvent, at: number) => {
    const last = tabs.length - 1;
    const to = e.key === 'ArrowRight' ? (at === last ? 0 : at + 1) : e.key === 'ArrowLeft' ? (at === 0 ? last : at - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (to === null) return;
    e.preventDefault();
    onTab(tabs[to]!.value);
    buttons.current.get(tabs[to]!.value)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={quiet ? 'flex self-start rounded-md border border-line p-0.5' : 'flex gap-1 border-b border-line'}>
      {tabs.map(({ value, label: words }, i) => (
        <button
          key={value}
          ref={(el) => void (el ? buttons.current.set(value, el) : buttons.current.delete(value))}
          type="button"
          role="tab"
          id={`${id}-${value}-tab`}
          aria-selected={tab === value}
          aria-controls={tab === value ? `${id}-${value}` : undefined}
          tabIndex={tab === value ? 0 : -1}
          onClick={() => onTab(value)}
          onKeyDown={(e) => onKeyDown(e, i)}
          className={
            quiet
              ? `rounded px-2.5 py-0.5 text-xs max-md:min-h-10 ${tab === value ? 'bg-active font-medium text-fg' : 'text-muted hover:text-fg'}`
              : `-mb-px border-b-2 px-2.5 py-2 text-sm max-md:min-h-11 ${tab === value ? 'border-accent font-medium text-fg' : 'border-transparent text-muted hover:text-fg'}`
          }
        >
          {words}
        </button>
      ))}
    </div>
  );
}

/** What the chosen tab shows. */
export const tabPanel = (id: string, value: string) => ({ role: 'tabpanel', id: `${id}-${value}`, 'aria-labelledby': `${id}-${value}-tab` }) as const;
