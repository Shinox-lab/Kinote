import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { api } from '../../lib/api.js';
import { adminScreens } from '../../lib/console.js';
import { useWorkspace } from '../../lib/queries.js';
import { PAGE_WIDTH_OPTIONS, setPageWidth, usePageWidth } from '../../lib/pageUi.js';
import { endSession } from '../../lib/queryClient.js';
import { loadSession } from '../../lib/session.js';
import { applyTheme, loadTheme, saveTheme, type ThemeChoice } from '../../lib/theme.js';
import { MenuButton, type MenuItem } from '../ui/Menu.js';
import { MonitorIcon, MoonIcon, MoreIcon, SunIcon } from '../icons.js';

const THEMES: Array<{ value: ThemeChoice; label: string; icon: typeof SunIcon }> = [
  { value: 'system', label: 'System', icon: MonitorIcon },
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
];

/** The person's initials for the account tile: "Olive Owner" reads OO. */
function initials(name: string | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  return `${words[0]![0] ?? ''}${words[1]?.[0] ?? ''}`.toUpperCase();
}

/**
 * The foot of the sidebar: who is signed in. The row opens the account menu:
 * appearance (light/dark/system and the width every page reads at) and sign-out
 * live here, not in the sidebar.
 */
export function AccountRow() {
  const router = useRouter();
  const user = loadSession()?.user;
  const { tenant, role, account } = useWorkspace();
  const settingsTo = adminScreens(role)[0]?.to;
  const [theme, setTheme] = useState<ThemeChoice>(() => loadTheme());
  const width = usePageWidth();

  const signOut = useMutation({
    mutationFn: () => api.signOut(),
    // Signed out here even when the server could not be told: the token is dropped either way.
    onSettled: () => {
      router.history.push(endSession());
    },
  });

  function choose(next: ThemeChoice) {
    setTheme(next);
    saveTheme(next);
    applyTheme(next);
  }

  const items: MenuItem[] = [
    ...THEMES.map(({ value, label, icon: Icon }, i) => ({
      label,
      icon: <Icon />,
      checked: theme === value,
      onSelect: () => choose(value),
      ...(i === 0 ? { group: 'Appearance' } : {}),
    })),
    ...PAGE_WIDTH_OPTIONS.map(({ value, label }, i) => ({
      label,
      checked: width === value,
      onSelect: () => setPageWidth(value),
      ...(i === 0 ? { group: 'Page width', apart: true } : {}),
    })),
  ];
  const more: MenuItem[] = [];
  if (settingsTo) more.push({ label: 'Settings & members', onSelect: () => void router.navigate({ to: settingsTo, params: { tenantSlug: tenant.slug } }) });
  if (account !== 'none') more.push({ label: account === 'set-up' ? 'Set up my own login' : 'Account and security', onSelect: () => router.history.push('/account') });
  more.push({ label: 'Sign out', onSelect: () => signOut.mutate() });
  more[0]!.apart = true;

  return (
    <div className="border-t border-line px-1 pt-2">
      <MenuButton label="Account" up items={[...items, ...more]} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover max-md:min-h-11">
        <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-[11px] font-semibold text-accent-text">
          {initials(user?.name)}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-fg">{user?.name}</span>
        <span aria-hidden="true" className="shrink-0 text-muted">
          <MoreIcon />
        </span>
      </MenuButton>
    </div>
  );
}
