import { useRef, type ReactNode } from 'react';
import { Button } from '../ui.js';

/** A button that opens the file chooser. */
export function UploadButton({ label, onFiles, children, variant = 'primary' }: { label: string; onFiles: (files: File[]) => void; children: ReactNode; variant?: 'primary' | 'secondary' }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant={variant} onClick={() => input.current?.click()}>
        {children}
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label={label}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length > 0) onFiles(picked);
        }}
      />
    </>
  );
}
