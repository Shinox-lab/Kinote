import { MoreIcon } from '../icons.js';
import { MenuButton, type MenuItem } from './Menu.js';

/** The ⋯ at the end of a bar. Nothing when it would be empty. */
export function MoreMenu({ label, items }: { label: string; items: readonly MenuItem[] }) {
  if (items.length === 0) return null;
  return (
    <MenuButton label={label} title={label} right items={items} className="flex size-8 shrink-0 items-center justify-center rounded-md text-lg text-muted hover:bg-hover hover:text-fg max-md:size-11">
      <MoreIcon />
    </MenuButton>
  );
}
