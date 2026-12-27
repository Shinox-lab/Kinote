import { useRef, useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { errorMessage } from '../../lib/api.js';
import { createNamedPage } from '../../lib/newPage.js';
import { startWithTitleEdit } from '../../lib/pageUi.js';
import { useRefresh, useWorkspace } from '../../lib/queries.js';
import { useUploads, type UploadTarget } from '../../lib/useUploads.js';
import { PlusIcon } from '../icons.js';
import { FolderPicker } from './FolderPicker.js';
import { MenuButton, type MenuItem } from '../ui/Menu.js';
import { useToast } from '../ui/toast.js';

/** Makes a page and opens it with its title ready to be typed over. */
function useCreatePage() {
  const { tenant } = useWorkspace();
  const toast = useToast();
  const refresh = useRefresh();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (to: UploadTarget) => createNamedPage({ space_id: to.spaceId, parent_id: to.parentId, title: 'Untitled' }),
    onSuccess: (page, to) => {
      startWithTitleEdit(page.id);
      void refresh('tree', to.spaceId);
      void refresh('contents', to.spaceId);
      void navigate({ to: '/w/$tenantSlug/p/$pageId', params: { tenantSlug: tenant.slug, pageId: page.id } });
    },
    onError: (err) => toast.show({ text: errorMessage(err), bad: true }),
  });
}

/** The two choosers behind "Upload files" and "Upload folder". `to` null asks where the files go. */
function useChoosers(to: UploadTarget | null, name: string) {
  const { add } = useUploads();
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const input = (ref: typeof files, label: string, more: object) => (
    <input
      ref={ref}
      type="file"
      multiple
      hidden
      aria-label={label}
      {...more}
      onChange={(e) => {
        const picked = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (picked.length > 0) void add(picked, to);
      }}
    />
  );
  const items: MenuItem[] = [
    { label: 'Upload files', onSelect: () => files.current?.click(), apart: true },
    { label: 'Upload folder', onSelect: () => folder.current?.click() },
  ];
  const inputs = (
    <>
      {input(files, `Choose files to upload to ${name}`, {})}
      {/* Not in React's types; every browser that chooses folders knows it by this name. */}
      {input(folder, `Choose a folder to upload to ${name}`, { webkitdirectory: '' })}
    </>
  );
  return { items, inputs };
}

/** What can be put in a folder, for + New in the bar and a right click on empty space. `inputs` goes on the screen, once. */
export function useNewItems(target: UploadTarget | null, onFolder: () => void): { items: MenuItem[]; inputs: ReactNode } {
  const create = useCreatePage();
  const choosers = useChoosers(target, target?.name ?? '');
  if (!target) return { items: [], inputs: null };
  return { items: [{ label: 'Folder', onSelect: onFolder }, { label: 'Page', onSelect: () => create.mutate(target) }, ...choosers.items], inputs: choosers.inputs };
}

/** The same where there is no folder to put things in, as on Home: where they go is asked. */
export function useNewAnywhere(): { items: MenuItem[]; inputs: ReactNode } {
  const create = useCreatePage();
  const choosers = useChoosers(null, 'a place you choose');
  const [asking, setAsking] = useState(false);
  return {
    items: [{ label: 'Page', onSelect: () => setAsking(true) }, ...choosers.items],
    inputs: (
      <>
        {choosers.inputs}
        {asking && (
          <FolderPicker
            title="Where should the new page go?"
            action="Make it here"
            onPick={(place) => {
              setAsking(false);
              create.mutate(place);
            }}
            onClose={() => setAsking(false)}
          />
        )}
      </>
    ),
  };
}

/** The bar's + New. Nothing for someone who may not add anything here. */
export function NewMenu({ items, name }: { items: MenuItem[]; name: string }) {
  if (items.length === 0) return null;
  return (
    <MenuButton
      label="New"
      title={`Add to ${name}`}
      items={items}
      right
      className="flex h-8 items-center gap-1 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg hover:opacity-90 max-md:size-11 max-md:justify-center max-md:px-0"
    >
      <PlusIcon />
      <span className="max-md:hidden">New</span>
    </MenuButton>
  );
}
