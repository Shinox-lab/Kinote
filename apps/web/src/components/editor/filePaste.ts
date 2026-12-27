import { getNearestBlockPos } from '@blocknote/core';
import type { UploadResult, UploadTarget } from '../../lib/useUploads.js';
import type { EditorPlace } from './menus.js';
import type { WikiEditor } from './schema.js';

// Pasting a file into a page makes a real Kinote file under that page,
// then leaves a fileEmbed block pointing at it. The bytes never go in the
// page's Yjs document: the block holds a document id.

/** The files in a paste or drop (empty for everything else). */
export function filesOf(data: DataTransfer | null): File[] {
  return data ? Array.from(data.files) : [];
}

/** The block a drop landed on and which side of it the file should go. */
export function dropTarget(
  editor: WikiEditor,
  at: { left: number; top: number }
): { reference: string; placement: 'before' | 'after' } | null {
  const pos = editor.prosemirrorView.posAtCoords(at);
  if (!pos) return null;
  const { node } = getNearestBlockPos(editor.prosemirrorView.state.doc, pos.pos);
  const id = String(node.attrs.id);
  const rect = editor.domElement?.querySelector(`[data-id="${id}"]`)?.getBoundingClientRect();
  return { reference: id, placement: rect && (rect.top + rect.bottom) / 2 > at.top ? 'before' : 'after' };
}

/** Puts files in the text at a block, and answers the blocks made: none when that block is gone. */
export function insertEmbeds(editor: WikiEditor, embeds: readonly { documentId: string; name: string }[], at: { reference: string; placement: 'before' | 'after' }) {
  const reference = editor.getBlock(at.reference);
  if (!reference || embeds.length === 0) return [];
  const blocks = embeds.map((props) => ({ type: 'fileEmbed' as const, props }));
  // An empty line is replaced by the first file.
  if (at.placement === 'after' && reference.type === 'paragraph' && reference.content.length === 0) {
    const here = editor.getTextCursorPosition().block.id === reference.id;
    const first = editor.updateBlock(reference, blocks[0]!);
    const made = [first, ...editor.insertBlocks(blocks.slice(1), first, 'after')];
    // The writing goes on under them, not on them.
    const next = here && editor.getNextBlock(made.at(-1)!);
    if (next) editor.setTextCursorPosition(next, 'start');
    return made;
  }
  return editor.insertBlocks(blocks, reference, at.placement);
}

/** Queues files; `onResult` is told about each by its place in the list (`useUploads().add`). */
export type AddFiles = (files: readonly File[], target: UploadTarget, o: { keepAll: boolean; onResult: (index: number, result: UploadResult) => void }) => Promise<boolean>;

/**
 * Inserts a placeholder for each file, queues them, and points each block at its file once that is stored. A failed one
 * leaves its sentence in the block, and one that is skipped or cancelled takes its block away.
 */
export function insertFiles(
  editor: WikiEditor,
  files: File[],
  at: { reference: string; placement: 'before' | 'after' },
  place: EditorPlace,
  add: AddFiles,
  keepAll = false
): void {
  if (files.length === 0) return;
  const blocks = insertEmbeds(editor, files.map((file) => ({ name: file.name, documentId: '' })), at);

  const ids = blocks.map((b) => b.id);
  void add(files, { spaceId: place.spaceId, parentId: place.pageId, name: 'This page' }, {
    keepAll,
    onResult: (index, result) => {
      const block = ids[index] === undefined ? undefined : editor.getBlock(ids[index]);
      // Removed, changed or pointed elsewhere while it uploaded.
      if (block?.type !== 'fileEmbed' || block.props.documentId !== '') return;
      if (result === null) editor.removeBlocks([block]);
      else if ('error' in result) editor.updateBlock(block, { props: { error: result.error } });
      else editor.updateBlock(block, { props: { documentId: result.documentId, name: result.title, error: '' } });
    },
  });
}
