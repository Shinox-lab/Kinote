import { useId, useState } from 'react';
import { chunkSummary } from '../lib/chunks.js';
import { headingLine } from '../lib/search.js';
import { useVersionChunks } from '../lib/queries.js';
import { ChevronRightIcon } from './icons.js';
import { ErrorNote, Loading } from './ui.js';

/** The text search finds a file by, in the pieces it reads. For editors (the API refuses everyone else), and asked for when first opened. */
export function WhatSearchReads({ versionId }: { versionId: string }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const { data, error, isPending } = useVersionChunks(versionId, open);
  const parts = data?.chunks.length ?? 0;

  return (
    <section className="flex flex-col gap-2 border-t border-line pt-3">
      <h3>
        <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((v) => !v)} className="flex items-center gap-1 rounded text-sm font-medium text-muted hover:text-fg max-md:min-h-11">
          <span className={`transition-transform ${open ? 'rotate-90' : ''}`}>
            <ChevronRightIcon />
          </span>
          What search reads
        </button>
      </h3>
      <div id={panel} hidden={!open} className="flex flex-col gap-2">
        {open &&
          (error ? (
            <ErrorNote error={error} />
          ) : isPending ? (
            <Loading what="text" />
          ) : !data.ready ? (
            <p className="text-muted">The text is still being read.</p>
          ) : parts === 0 ? (
            <p className="text-muted">There is no text in it to search.</p>
          ) : (
            <>
              <p className="text-xs text-muted">
                {data.pageCount !== null && `${data.pageCount} ${data.pageCount === 1 ? 'page' : 'pages'}, `}
                read in {parts} {parts === 1 ? 'part' : 'parts'}
                {data.ocrUsed && ', from a picture of the text'}
                {!data.indexed && '. Search does not have it yet'}.
              </p>
              <ol aria-label="Text search reads" className="flex flex-col gap-2">
                {data.chunks.map((c) => (
                  <li key={c.ordinal} className="rounded-md border border-line bg-page p-2.5">
                    <p className="text-xs text-muted">{chunkSummary(c)}</p>
                    {c.headingPath.length > 0 && <p className="text-xs text-muted">{headingLine(c.headingPath)}</p>}
                    <p className="mt-1 whitespace-pre-wrap break-words text-[13px]">{c.text}</p>
                  </li>
                ))}
              </ol>
            </>
          ))}
      </div>
    </section>
  );
}
