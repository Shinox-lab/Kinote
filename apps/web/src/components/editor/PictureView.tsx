import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { FileVersion } from '@kinote/contracts';
import { PICTURE_SIZES, clampWidth, widthAfter, type Align } from '../../lib/picture.js';
import { useFileBytes } from '../../lib/useFileBytes.js';
import { useObjectUrl } from '../../lib/useObjectUrl.js';
import { useThumbnail } from '../../lib/useThumbnail.js';
import { MoreIcon } from '../icons.js';
import { MenuButton, type MenuItem } from '../ui/Menu.js';

export interface PictureProps {
  width: number;
  align: Align;
  caption: string;
}
const JUSTIFY: Record<Align, string> = { left: 'justify-start', center: 'justify-center', right: 'justify-end' };
const TEXT: Record<Align, string> = { left: 'text-left', center: 'text-center', right: 'text-right' };

/**
 * A picture on a page, without a card around it. Who may edit drags its edges, and finds the rest in its menu; a double
 * click (a click, for who reads) opens it large.
 */
export function PictureView({
  version,
  title,
  picture,
  update,
  choose,
  onOpen,
  more,
  busy,
  broken,
}: {
  version: FileVersion;
  title: string;
  picture: PictureProps;
  /** Null when it can only be looked at. */
  update: ((props: Partial<PictureProps>) => void) | null;
  /** Makes it what the keyboard acts on. */
  choose: () => void;
  onOpen: () => void;
  /** Open, Replace and so on: what is the same for any file in the text. */
  more: readonly MenuItem[];
  /** Another picture is on its way to take its place. */
  busy: boolean;
  /** Shown instead when the picture can't be. */
  broken: ReactNode;
}) {
  const { width, align } = picture;
  const { data, error } = useFileBytes(version.id);
  const whole = useObjectUrl(data?.bytes, version.mimeType);
  const small = useThumbnail(version.thumbnail === 'ready' && !whole ? version.id : null, 640);
  const url = whole ?? small;
  const [failed, setFailed] = useState(false);
  const figure = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; edge: 'left' | 'right'; width: number; column: number } | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [captioning, setCaptioning] = useState(false);

  if (error || failed) return broken;
  const shown = dragged ?? width;

  const move = (e: PointerEvent) => {
    const from = drag.current;
    if (from) setDragged(widthAfter(from, e.clientX - from.x, from.edge, align));
  };
  const stop = (keep: boolean) => {
    if (!drag.current) return;
    drag.current = null;
    setDragged(null);
    // One change for the whole drag, so one Undo takes it back.
    if (keep && dragged !== null && dragged !== width) update?.({ width: dragged });
    choose();
  };
  const edge = (side: 'left' | 'right') => (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      data-edge={side}
      className={`absolute inset-y-0 flex w-4 cursor-ew-resize touch-none items-center justify-center opacity-0 group-hover:opacity-100 max-md:hidden ${side === 'left' ? 'left-0' : 'right-0'} ${dragged === null ? '' : 'opacity-100'}`}
      onPointerDown={(e) => {
        if (e.button !== 0 || !figure.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, edge: side, width: figure.current.offsetWidth, column: figure.current.parentElement!.clientWidth };
      }}
      onPointerMove={move}
      onPointerUp={() => stop(true)}
      onPointerCancel={() => stop(false)}
    >
      <span className="h-12 max-h-[60%] w-1.5 rounded-full border border-page bg-fg/70" />
    </button>
  );

  const menu: MenuItem[] = [
    ...Object.entries(PICTURE_SIZES).map(([label, size]) => ({ label, checked: width === size, onSelect: () => update?.({ width: size }) })),
    { label: 'Its own size', checked: width === 0, onSelect: () => update?.({ width: 0 }) },
    ...(['left', 'center', 'right'] as const).map((side, i) => ({
      label: { left: 'Left', center: 'Centre', right: 'Right' }[side],
      checked: align === side,
      apart: i === 0,
      onSelect: () => update?.({ align: side }),
    })),
    { label: picture.caption ? 'Edit caption' : 'Add caption', apart: true, onSelect: () => setCaptioning(true) },
    ...more,
  ];
  const image = url && (
    <img
      src={url}
      alt={picture.caption || title}
      draggable={false}
      onError={whole ? () => setFailed(true) : undefined}
      onDoubleClick={update ? onOpen : undefined}
      className={`block rounded-md ${shown === 0 ? 'max-h-[75vh] max-w-full' : 'h-auto w-full'} ${busy ? 'opacity-40' : ''}`}
    />
  );

  return (
    <div className={`flex w-full py-1 ${JUSTIFY[align]}`} contentEditable={false} data-file-embed>
      <figure ref={figure} data-picture className="group relative m-0 min-w-10 max-w-full" style={shown === 0 ? undefined : { width: `${shown}%` }}>
        <div className="relative">
          {!image ? (
            <div aria-label="Loading picture" role="status" className="h-40 w-full min-w-60 animate-pulse rounded-md bg-hover" />
          ) : update ? (
            image
          ) : (
            <button type="button" aria-label={`Open ${title}`} className="block w-full cursor-zoom-in rounded-md" onClick={onOpen}>
              {image}
            </button>
          )}
          {busy && (
            <p role="status" className="absolute inset-0 flex items-center justify-center text-sm font-medium">
              Uploading…
            </p>
          )}
          {update && url && (
            <>
              {edge('left')}
              {edge('right')}
              <MenuButton
                label={`Picture ${title}`}
                title="Size, place and more"
                right
                items={menu}
                className="absolute right-2 top-2 flex size-8 items-center justify-center rounded-md border border-line bg-surface text-lg text-fg opacity-0 shadow-pop hover:bg-hover focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100 max-md:size-11 max-md:opacity-100"
              >
                <MoreIcon />
              </MenuButton>
            </>
          )}
        </div>
        {update && (captioning || picture.caption) ? (
          <CaptionInput value={picture.caption} align={align} focus={captioning} onChange={(caption) => update({ caption })} onDone={() => setCaptioning(false)} />
        ) : (
          picture.caption && <figcaption className={`pt-1.5 text-sm leading-snug text-muted ${TEXT[align]}`}>{picture.caption}</figcaption>
        )}
      </figure>
    </div>
  );
}

/** The width one press of an arrow key gives a picture that has its own size now. */
export function widthOf(figure: HTMLElement): number {
  return clampWidth((figure.offsetWidth / figure.parentElement!.clientWidth) * 100);
}

function CaptionInput({ value, align, focus, onChange, onDone }: { value: string; align: Align; focus: boolean; onChange: (value: string) => void; onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  // Someone else's change shows, except under the hands of who is typing here.
  useEffect(() => {
    if (document.activeElement !== input.current) setText(value);
  }, [value]);
  useEffect(() => {
    if (focus) input.current?.focus();
  }, [focus]);
  return (
    <input
      ref={input}
      aria-label="Caption"
      placeholder="Write a caption"
      maxLength={500}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value);
      }}
      onBlur={onDone}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
      }}
      className={`mt-1 w-full rounded bg-transparent px-1 py-0.5 text-sm leading-snug text-muted outline-none placeholder:text-muted focus:bg-hover ${TEXT[align]}`}
    />
  );
}
