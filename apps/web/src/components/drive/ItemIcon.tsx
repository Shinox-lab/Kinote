import type { ContentsItem } from '@kinote/contracts';
import { isKnownIcon } from '../../lib/emoji.js';
import { FileTypeTile } from '../FileTypeTile.js';
import { CollectionViewIcon, FolderIcon, PageIcon } from '../icons.js';

/** What a page or file looks like in a list: a page nothing is written on is a folder. */
export function ItemIcon({ item, large = false }: { item: Pick<ContentsItem, 'kind' | 'title' | 'icon' | 'hasText' | 'isCollection'>; large?: boolean }) {
  if (item.kind === 'file') return <FileTypeTile name={item.title} size={large ? 34 : 20} />;
  return (
    <span aria-hidden="true" className={`flex shrink-0 items-center justify-center text-muted ${large ? 'size-[34px] text-3xl' : 'size-5 text-lg'}`}>
      {isKnownIcon(item.icon) ? item.icon : item.isCollection ? <CollectionViewIcon /> : item.hasText ? <PageIcon /> : <FolderIcon />}
    </span>
  );
}
