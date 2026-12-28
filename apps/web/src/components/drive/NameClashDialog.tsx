import { useState } from 'react';
import type { Clash, ClashChoice } from '../../lib/uploadPlan.js';
import { Button, Checkbox } from '../ui.js';
import { Dialog } from '../ui/Dialog.js';

/** Asks what to do about each name that is taken, or once for all of them. */
export function NameClashDialog({ clashes, onAnswer }: { clashes: Clash[]; onAnswer: (choices: ClashChoice[] | null) => void }) {
  const [given, setGiven] = useState<ClashChoice[]>([]);
  const [all, setAll] = useState(false);
  const clash = clashes[given.length];
  if (!clash) return null;
  const left = clashes.slice(given.length);
  const folder = clash.kind === 'folder';

  const choose = (choice: ClashChoice) => {
    // "Replace" for all keeps both where there is nothing it could replace.
    const next = [...given, ...(all ? left : [clash]).map((c) => (choice === 'replace' && !c.canReplace ? 'keep' : choice))];
    if (next.length === clashes.length) onAnswer(next);
    else setGiven(next);
  };

  return (
    <Dialog
      title={folder ? `There is already a folder called “${clash.name}”` : `“${clash.name}” is already here`}
      onClose={() => onAnswer(null)}
      footer={
        <>
          <Button variant="secondary" onClick={() => choose('skip')}>
            Skip
          </Button>
          {clash.canReplace && (
            <Button variant="secondary" onClick={() => choose('replace')}>
              Replace
            </Button>
          )}
          <Button variant={folder ? 'secondary' : 'primary'} onClick={() => choose('keep')}>
            {folder ? 'Make another' : 'Keep both'}
          </Button>
          {folder && <Button onClick={() => choose('add')}>Add to it</Button>}
        </>
      }
    >
      <p className="text-sm text-muted">
        {folder
          ? 'Add these files to it, or make another folder beside it.'
          : clash.canReplace
            ? 'Replacing adds yours as the newest version. The one that is here stays in its versions.'
            : 'Yours can be kept beside it, under a name of its own.'}
      </p>
      {left.length > 1 && (
        <div className="mt-3">
          <Checkbox label={`Do this for all ${left.length}`} checked={all} onChange={setAll} />
        </div>
      )}
    </Dialog>
  );
}
