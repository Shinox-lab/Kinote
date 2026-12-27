import { useEffect, useRef, type ReactNode } from 'react';
import type { ContentsItem, SpaceResponse } from '@kinote/contracts';
import { changedWhen, stateWord } from '../../lib/drive.js';
import { fileType } from '../../lib/fileType.js';
import { formatBytes } from '../../lib/fileUi.js';
import { versionWho, whenLabel } from '../../lib/history.js';
import { useFileVersions, useUsedOn, useWorkspace } from '../../lib/queries.js';
import { loadSession } from '../../lib/session.js';
import { DocumentLink } from '../DocumentLink.js';
import { FileVersions } from '../FileVersions.js';
import { CloseIcon } from '../icons.js';
import { ItemIcon } from './ItemIcon.js';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5">
      <dt className="w-20 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
function When({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={whenLabel(iso)}>
      {changedWhen(iso)}
    </time>
  );
}

/** The pages that show it in their text. Nothing at all when there are none. */
function ShownOn({ id }: { id: string }) {
  const { tenant } = useWorkspace();
  const { data } = useUsedOn(id);
  if (!data || (data.count === 0 && !data.hidden)) return null;
  const more = data.count - data.pages.length;
  return (
    <Fact label="Shown on">
      <ul aria-label="Shown on" className="flex flex-col gap-1">
        {data.pages.map((p) => (
          <li key={p.id}>
            <DocumentLink tenantSlug={tenant.slug} kind="page" id={p.id} className="text-accent-text hover:underline">
              {p.title}
            </DocumentLink>
            <span className="text-muted"> in {p.spaceName}</span>
          </li>
        ))}
        {more > 0 && <li className="text-muted">and {more === 1 ? '1 more page' : `${more} more pages`}</li>}
        {data.hidden && <li className="text-muted">{data.count > 0 ? "and pages you can't see" : "Pages you can't see"}</li>}
      </ul>
    </Fact>
  );
}

/** What there is to know about one page or file, beside the list or the preview: where it is, by whom, and its versions. */
export function DetailsPanel({ item, where, role, onClose }: { item: ContentsItem; where: string; role: SpaceResponse['myRole']; onClose: () => void }) {
  const panel = useRef<HTMLElement>(null);
  const isFile = item.kind === 'file';
  const { data: versions } = useFileVersions(item.id, isFile);
  const first = versions?.at(-1);
  const selfId = loadSession()?.user.id ?? null;

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // A button that went away while it had the focus leaves it on the body.
      const mine = document.activeElement === document.body || panel.current?.contains(document.activeElement);
      if (e.key !== 'Escape' || !mine) return;
      e.preventDefault();
      // What is behind it stays open.
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={`Details of ${item.title}`}
      className="fixed inset-y-0 right-0 z-[55] flex w-[340px] max-w-full flex-col gap-3 overflow-y-auto border-l border-line bg-surface p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm shadow-pop outline-none max-md:w-full"
    >
      <div className="flex items-start gap-2">
        <span className="pt-0.5">
          <ItemIcon item={item} />
        </span>
        <h2 className="min-w-0 flex-1 break-words text-base font-semibold">{item.title}</h2>
        <button type="button" aria-label="Close details" className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover max-md:size-11" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <dl>
        <Fact label="In">{where}</Fact>
        <Fact label="Type">{isFile ? fileType(item.title, versions?.[0]?.mimeType).label : item.isCollection ? 'Table' : item.hasText ? 'Page' : 'Folder'}</Fact>
        {item.sizeBytes !== null && <Fact label="Size">{formatBytes(item.sizeBytes)}</Fact>}
        {item.itemsInside > 0 && <Fact label="Inside">{item.itemsInside === 1 ? '1 item' : `${item.itemsInside} items`}</Fact>}
        {stateWord(item.state) && <Fact label="State">{stateWord(item.state)}</Fact>}
        {first && (
          <Fact label="Added">
            <When iso={first.createdAt} /> by {versionWho(first, selfId).name}
          </Fact>
        )}
        <Fact label="Changed">
          <When iso={item.changedAt} />
          {item.changedBy && ` by ${item.changedBy}`}
        </Fact>
        <ShownOn id={item.id} />
      </dl>
      {isFile && (
        <section aria-label="Versions" className="border-t border-line pt-3">
          <h3 className="text-sm font-medium text-muted">Versions</h3>
          <FileVersions fileId={item.id} role={role} shownId={null} canRestore={role !== null && role !== 'viewer' && !item.fromSource} />
        </section>
      )}
    </aside>
  );
}
