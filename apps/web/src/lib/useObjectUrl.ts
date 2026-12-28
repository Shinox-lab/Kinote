import { useEffect, useState } from 'react';

/** An address for bytes this tab holds, so no token is in it; given back when the bytes change or the viewer goes away. */
export function useObjectUrl(bytes: ArrayBuffer | undefined, mimeType: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!bytes) return setUrl(null);
    const made = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [bytes, mimeType]);
  return url;
}
