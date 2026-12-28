import type * as Y from 'yjs';
import { plainText } from '../lib/pageText.js';
import { Button } from './ui.js';
import { useToast } from './ui/toast.js';

/**
 * Over a page whose tab was opened before Kinote was updated. The page can be read but not written, and what was typed
 * and never saved stays on the screen until it is copied.
 */
export function OutdatedNote({ ydoc, unsaved }: { ydoc: Y.Doc | null; unsaved: boolean }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ydoc ? plainText(ydoc) : '');
      toast.show({ text: 'Copied.' });
    } catch {
      toast.show({ text: 'The browser did not allow copying. Select the text on the page and copy it from there.', bad: true });
    }
  };
  return (
    <div role="alert" className="sticky top-12 z-20 mx-auto mt-3 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-4 py-3 text-sm shadow-pop">
      <p className="min-w-56 flex-1">
        Kinote was updated. Reload to go on editing.
        {unsaved && <span className="block text-danger">What you typed in the last moments is not saved yet. Copy it before you reload.</span>}
      </p>
      {unsaved && (
        <Button variant="secondary" onClick={() => void copy()}>
          Copy the page's text
        </Button>
      )}
      <Button onClick={() => window.location.reload()}>Reload</Button>
    </div>
  );
}
