import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Button, ErrorNote } from '../ui.js';
import { Dialog } from './Dialog.js';

/** Asks once before something that has no Undo. It stays open, saying why, when that fails. */
export function ConfirmDialog({ title, children, label, run, onClose }: { title: string; children: ReactNode; label: string; run: () => Promise<unknown>; onClose: () => void }) {
  const go = useMutation({ mutationFn: run, onSuccess: onClose });
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" disabled={go.isPending} onClick={() => go.mutate()}>
            {label}
          </Button>
        </>
      }
    >
      <div className="text-sm">{children}</div>
      <ErrorNote error={go.error} />
    </Dialog>
  );
}
