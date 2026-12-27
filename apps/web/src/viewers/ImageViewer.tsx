import { useObjectUrl } from '../lib/useObjectUrl.js';

export default function ImageViewer({ bytes, mimeType, name }: { bytes: ArrayBuffer; mimeType: string; name: string }) {
  const url = useObjectUrl(bytes, mimeType);
  if (!url) return null;
  return <div className="flex justify-center"><img src={url} alt={name} className="max-h-[75vh] max-w-full object-contain" /></div>;
}
