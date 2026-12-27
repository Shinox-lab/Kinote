import { useRef } from 'react';
import { PlusIcon } from './icons.js';
import { MenuButton } from './ui/Menu.js';

/**
 * The "+" of a space row: add a new page there, or upload files or a whole folder into it.
 * The file choosers are hidden inputs.
 */
export function AddMenu({
  label,
  className,
  onNewPage,
  onFiles,
}: {
  /** Names the button, e.g. "Docs" gives "Add to Docs". */
  label: string;
  className: string;
  onNewPage: () => void;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <MenuButton
        label={`Add to ${label}`}
        title="Add a page or upload files"
        right
        className={className}
        items={[
          { label: 'New page', onSelect: onNewPage },
          { label: 'Upload files', onSelect: () => input.current?.click(), apart: true },
          { label: 'Upload folder', onSelect: () => folderInput.current?.click() },
        ]}
      >
        <PlusIcon />
      </MenuButton>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label={`Upload files to ${label}`}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length > 0) onFiles(picked);
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        aria-label={`Upload a folder to ${label}`}
        // Not in React's types; every browser that chooses folders knows it by this name.
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length > 0) onFiles(picked);
        }}
      />
    </>
  );
}
