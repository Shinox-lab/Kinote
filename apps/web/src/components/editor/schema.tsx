import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactBlockSpec, createReactInlineContentSpec } from '@blocknote/react';
import { UNTITLED_DRAWING, calloutConfig, collectionViewConfig, drawingConfig, fileEmbedConfig, groupMentionConfig, groupMentionPath, mentionConfig, mentionPath, pageLinkConfig, pageLinkPath } from '@kinote/contracts';
import { FileEmbedView } from './FileEmbedView.js';
import { PageLinkView } from './PageLinkView.js';
import { CollectionViewBlock } from '../views/CollectionViewBlock.js';
import { DrawingBlock } from '../drawing/DrawingBlock.js';

/** The web side of a page link (`pageLinkConfig`); the server editors share its type and props. */
const pageLink = createReactInlineContentSpec(pageLinkConfig, {
  render: ({ inlineContent }) => (
    <PageLinkView documentId={inlineContent.props.documentId} title={inlineContent.props.title} />
  ),
  // Copied out of the editor, a page link is a plain link with its title.
  toExternalHTML: ({ inlineContent }) => (
    <a href={pageLinkPath(inlineContent.props.documentId)}>{inlineContent.props.title || 'Untitled'}</a>
  ),
});

/** A mentioned person, by the name they had when mentioned (`mentionConfig`; the server's has the same type and props). */
const mention = createReactInlineContentSpec(mentionConfig, {
  render: ({ inlineContent }) => (
    <span className="mention" data-mention={inlineContent.props.userId}>
      @{inlineContent.props.name || 'Someone'}
    </span>
  ),
  toExternalHTML: ({ inlineContent }) => (
    <a href={mentionPath(inlineContent.props.userId)}>@{inlineContent.props.name || 'Someone'}</a>
  ),
});

/** A mentioned group: everyone in it who can read the page is told (`groupMentionConfig`, the same on the server). */
const groupMention = createReactInlineContentSpec(groupMentionConfig, {
  render: ({ inlineContent }) => (
    <span className="mention mention-group" data-group-mention={inlineContent.props.groupId}>
      @{inlineContent.props.name || 'Group'}
    </span>
  ),
  toExternalHTML: ({ inlineContent }) => (
    <a href={groupMentionPath(inlineContent.props.groupId)}>@{inlineContent.props.name || 'Group'}</a>
  ),
});

/** A file in the text: a picture, or a card; always pointing at the file document. */
const fileEmbed = createReactBlockSpec(fileEmbedConfig, {
  render: ({ block, editor }) => {
    // The block as it is now: another person may have changed or removed it since this render.
    const now = () => {
      const found = editor.getBlock(block.id);
      return found?.type === 'fileEmbed' ? found : null;
    };
    return (
      <FileEmbedView
        props={block.props}
        edit={
          editor.isEditable
            ? {
                now: () => now()?.props ?? null,
                update: (props) => {
                  const found = now();
                  if (found) editor.updateBlock(found, { props });
                },
                remove: () => {
                  const found = now();
                  if (found) editor.removeBlocks([found]);
                },
                choose: () => {
                  if (now()) editor.setTextCursorPosition(block.id);
                },
              }
            : null
        }
      />
    );
  },
})();

/** The emoji a callout cycles through when its emoji is clicked. */
export const CALLOUT_EMOJI = ['💡', '⚠️', '✅', '❗', '📌', 'ℹ️'];

/** A callout: a tinted block led by an emoji (`calloutConfig`; the server's has the same type and props). */
const callout = createReactBlockSpec(calloutConfig, {
  render: ({ block, editor, contentRef }) => {
    const next = CALLOUT_EMOJI[(CALLOUT_EMOJI.indexOf(block.props.emoji) + 1) % CALLOUT_EMOJI.length]!;
    return (
      <div className="callout" data-emoji={block.props.emoji}>
        <button
          type="button"
          contentEditable={false}
          className="callout-emoji"
          aria-label={`Callout icon ${block.props.emoji}; change it`}
          disabled={!editor.isEditable}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.updateBlock(block, { props: { emoji: next } })}
        >
          {block.props.emoji}
        </button>
        <div className="callout-text" ref={contentRef} />
      </div>
    );
  },
})();

/** A collection view: tabs of table, board, calendar and timeline views of a collection (`collectionViewConfig`). */
const collectionView = createReactBlockSpec(collectionViewConfig, {
  render: ({ block, editor }) => (
    <CollectionViewBlock
      collectionId={block.props.collectionId}
      title={block.props.title}
      views={block.props.views}
      editable={editor.isEditable}
      update={(edit) => {
        // Read the block as it is now: another person may have changed its views since this render.
        const now = editor.getBlock(block.id);
        if (now?.type === 'collectionView') editor.updateBlock(now, { props: edit(now.props) });
      }}
    />
  ),
  toExternalHTML: ({ block }) => (
    <p>
      Collection view: <a href={pageLinkPath(block.props.collectionId)}>collection</a>
    </p>
  ),
})();

/** An Excalidraw drawing (`drawingConfig`): the scene lives beside the blocks in the page document. */
const drawing = createReactBlockSpec(drawingConfig, {
  // Not selectable: ProseMirror leaves the canvas's pointer and key events to Excalidraw.
  meta: { selectable: false },
  render: ({ block, editor }) => (
    <DrawingBlock
      drawingId={block.props.drawingId}
      title={block.props.title}
      height={Number(block.props.height)}
      editable={editor.isEditable}
      update={(props) => {
        const now = editor.getBlock(block.id);
        if (now?.type === 'drawing') editor.updateBlock(now, { props });
      }}
    />
  ),
  // Copied out of Kinote, a drawing is its title (its scene stays on the page).
  toExternalHTML: ({ block }) => <p>Drawing: {block.props.title || UNTITLED_DRAWING}</p>,
})();

/** BlockNote's block for what is at a web address: one that is on a page stays, but pasted HTML makes no new one, as Kinote loads nothing from other sites. The words around it are kept. */
function notPasted<T extends { implementation: object }>(spec: T): T {
  return { ...spec, implementation: { ...spec.implementation, parse: undefined } };
}
const { image, video, audio, file } = defaultBlockSpecs;

/** The wiki's block schema: BlockNote's defaults plus page links, mentions, embedded files, callouts, collection views and drawings (the same as the server's). */
export const wikiSchema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, image: notPasted(image), video: notPasted(video), audio: notPasted(audio), file: notPasted(file), fileEmbed, callout, collectionView, drawing },
  inlineContentSpecs: { ...defaultInlineContentSpecs, pageLink, mention, groupMention },
});

export type WikiEditor = typeof wikiSchema.BlockNoteEditor;
