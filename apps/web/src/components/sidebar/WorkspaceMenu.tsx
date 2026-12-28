import { useState } from 'react';
import { useRouter } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.js';
import { queryClient } from '../../lib/queryClient.js';
import { ME_KEY, useWorkspace } from '../../lib/queries.js';
import { ConfirmDialog } from '../ui/ConfirmDialog.js';
import { MenuButton } from '../ui/Menu.js';
import { ChevronsUpDownIcon } from '../icons.js';
import { ROW } from './NavRow.js';

/** The workspace's initial in a square, and its name. */
function WorkspaceName({ name }: { name: string }) {
  return (
    <>
      <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded bg-fg text-xs font-bold text-page">
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="truncate">{name}</span>
    </>
  );
}

/** The top of the sidebar: the workspace's name, and the way to others. Someone a partner let in has just the one. */
export function WorkspaceMenu() {
  const { tenant, partnerSignIn } = useWorkspace();
  if (!partnerSignIn) return <WorkspaceSwitcher />;
  return (
    <p className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-sm font-medium text-fg">
      <WorkspaceName name={tenant.name} />
    </p>
  );
}

/** The workspace's name; opens a list to switch to another workspace, make one or leave. */
function WorkspaceSwitcher() {
  const { tenant } = useWorkspace();
  const { data: me } = useQuery({ queryKey: ME_KEY, queryFn: () => api.me(), staleTime: 30_000 });
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const others = (me?.memberships ?? []).filter((m) => m.tenant.id !== tenant.id);
  const go = (tenantSlug: string) => void router.navigate({ to: '/w/$tenantSlug', params: { tenantSlug } });

  return (
    <>
      <MenuButton
        label={`Workspace: ${tenant.name}`}
        className={`${ROW} font-medium`}
        items={[
          { label: tenant.name, group: 'Workspaces', checked: true, onSelect: () => go(tenant.slug) },
          ...others.map((m) => ({ label: m.tenant.name, checked: false, onSelect: () => go(m.tenant.slug) })),
          { label: 'New workspace', apart: true, onSelect: () => void router.navigate({ to: '/new-workspace' }) },
          { label: 'Leave workspace…', onSelect: () => setLeaving(true) },
        ]}
      >
        <WorkspaceName name={tenant.name} />
        <span className="ml-auto text-muted">
          <ChevronsUpDownIcon />
        </span>
      </MenuButton>
      {leaving && (
        <ConfirmDialog
          title={`Leave ${tenant.name}?`}
          label="Leave workspace"
          run={async () => {
            await api.leaveWorkspace();
            // Everything cached belonged to this workspace's access; `/` opens another workspace or the create screen.
            queryClient.clear();
            await router.navigate({ to: '/' });
          }}
          onClose={() => setLeaving(false)}
        >
          You lose access to its spaces and pages until someone invites you again.
        </ConfirmDialog>
      )}
    </>
  );
}
