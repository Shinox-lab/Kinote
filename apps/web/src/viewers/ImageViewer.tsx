import { PICTURE } from './picture.js';
import { useObjectUrl } from '../lib/useObjectUrl.js';

export default function ImageViewer({ bytes, mimeType, name }: { bytes: ArrayBuffer; mimeType: string; name: string }) {
  const url = useObjectUrl(bytes, mimeType);
  if (!url) return null;
  return <div className="flex justify-center"><img src={url} alt={name} className={PICTURE} /></div>;
}
