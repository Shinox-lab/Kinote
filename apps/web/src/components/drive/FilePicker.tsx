import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { Found } from '@kinote/contracts';
import { api } from '../../lib/api.js';
import { useTenantKey } from '../../lib/queries.js';
import { FileTypeTile } from '../FileTypeTile.js';
import { ErrorNote, Loading } from '../ui.js';
import { Dialog } from '../ui/Dialog.js';

/** Chooses a file that is in Kinote already, by name; the newest are there before anything is typed. */
export function FilePicker({ type, onPick, onClose }: { type: 'picture' | 'file'; onPick: (file: Found) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const words = q.trim();
  const { data: found, error } = useQuery({ queryKey: useTenantKey('find', type, words), queryFn: () => api.find({ q: words, type }), staleTime: 0, placeholderData: keepPreviousData });
  const what = type === 'picture' ? 'picture' : 'file';
  return (
    <Dialog title={`Choose a ${what} from Kinote`} onClose={onClose}>
      <input
        type="search"
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label={`Search for a ${what}`}
        placeholder={`Search for a ${what} by name`}
        className="w-full rounded-md border border-line bg-page px-3 py-2 text-sm placeholder:text-muted"
      />
      <ErrorNote error={error} />
      <div className="min-h-56 pt-2">
        {!found ? (
          !error && <Loading what={`${what}s`} />
        ) : (
          <ul aria-label="Found">
            {found.map((f) => (
              <li key={f.id}>
                <button type="button" className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-hover max-md:min-h-12" onClick={() => onPick(f)}>
                  <FileTypeTile name={f.title} size={20} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{f.title}</span>
                    <span className="block truncate text-xs text-muted">{f.within}</span>
                  </span>
                </button>
              </li>
            ))}
            {found.length === 0 && <li className="px-2 py-2 text-sm text-muted">{words ? `No ${what} by that name.` : `There are no ${what}s yet.`}</li>}
          </ul>
        )}
      </div>
      <p className="pt-2 text-xs text-muted">It stays where it is. People see it here if they can open that place.</p>
    </Dialog>
  );
}
