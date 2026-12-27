import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useThumbnail } from '../lib/useThumbnail.js';

/**
 * A file's small picture in a list; `instead` stands there until it comes, and stays when it can't. Asked for only once
 * the place is (nearly) in sight: a folder may hold thousands.
 */
export function Thumbnail({ versionId, instead, className }: { versionId: string; instead: ReactNode; className: string }) {
  const place = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver(([entry]) => entry?.isIntersecting && setNear(true), { rootMargin: '300px' });
    io.observe(place.current!);
    return () => io.disconnect();
  }, []);
  const url = useThumbnail(near ? versionId : null, 320);
  return (
    <span ref={place} className="flex size-full items-center justify-center">
      {/* The file's name is right beside it. */}
      {url && !broken ? <img src={url} alt="" draggable={false} onError={() => setBroken(true)} className={className} /> : instead}
    </span>
  );
}
