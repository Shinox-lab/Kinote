import { useEffect, useState } from 'react';

export interface PictureFile {
  bytes: ArrayBuffer;
  type: string;
}

const NONE: ReadonlyMap<string, string> = new Map();

/** `useObjectUrl` for several: an address for each file, under the same names. Pass the same map while nothing changed. */
export function useObjectUrls(files: ReadonlyMap<string, PictureFile> | undefined): ReadonlyMap<string, string> {
  const [urls, setUrls] = useState(NONE);
  useEffect(() => {
    if (!files?.size) return setUrls(NONE);
    const made = new Map([...files].map(([name, f]) => [name, URL.createObjectURL(new Blob([f.bytes], { type: f.type }))]));
    setUrls(made);
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);
  return urls;
}
