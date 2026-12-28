/**
 * The format of a page's blocks, raised whenever a block gains something an older tab does not know: such a tab would
 * drop it from every page it opens, just by being open. A tab says which one it was built for; the servers let only
 * tabs of this one, or a newer one, write. One that says nothing is 1.
 *
 * Raise it only in a release after the one in which every service checks it.
 */
export const EDITOR_FORMAT = 2;
/** Where a tab says so in the address of its live-editing socket. */
export const EDITOR_FORMAT_PARAM = 'format';

/** Whether a tab that says `said` may write pages of `required`. */
export function mayWriteFormat(said: number | string | null | undefined, required: number): boolean {
  return Number(said ?? 1) >= required;
}

/**
 * The custom inline content of the wiki's editor, shared by the web editor
 * (React rendering) and the server editors (plain rendering), which must
 * agree on type and props or a server conversion drops the node.
 */
export const pageLinkConfig = {
  type: 'pageLink',
  propSchema: {
    documentId: { default: '' },
    /** The target's title when the link was made: what plain text, search and the router read. */
    title: { default: '' },
  },
  content: 'none',
} as const;

/** The Markdown form of a page link is a link to this path, so it survives a Markdown round trip. */
export const pageLinkPath = (documentId: string) => `/p/${documentId}`;
export const PAGE_LINK_PATH = /^\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** A person mentioned in a page: `@name`, notified once per place. */
export const mentionConfig = {
  type: 'mention',
  propSchema: {
    userId: { default: '' },
    /** The person's name when they were mentioned: what plain text reads. */
    name: { default: '' },
  },
  content: 'none',
} as const;

/** The Markdown form of a mention is a link to this path, as for page links. */
export const mentionPath = (userId: string) => `/u/${userId}`;
export const MENTION_PATH = /^\/u\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** A mentioned group: everyone in it who can read the page is told, as if each were mentioned. */
export const groupMentionConfig = {
  type: 'groupMention',
  propSchema: {
    groupId: { default: '' },
    /** The group's name when it was mentioned: what plain text reads. */
    name: { default: '' },
  },
  content: 'none',
} as const;

/** The Markdown form of a group mention. */
export const groupMentionPath = (groupId: string) => `/g/${groupId}`;
export const GROUP_MENTION_PATH = /^\/g\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * A file pasted into a page: a link to the file document (never a raw storage
 * URL), so permissions, renames and new versions keep working.
 */
export const fileEmbedConfig = {
  type: 'fileEmbed',
  propSchema: {
    documentId: { default: '' },
    /** The stored name, shown while the file is being read or when it is gone. */
    name: { default: '' },
    /** A failed upload's sentence; empty once the file is stored. */
    error: { default: '' },
    /** A picture's width in percent of the text's, 10 to 100; 0 is its own size, as far as it fits. */
    width: { default: 0 },
    /** Where a picture narrower than the text stands. */
    align: { default: 'left', values: ['left', 'center', 'right'] },
    /** The line under a picture; in Markdown it is the picture's (or the link's) text. */
    caption: { default: '' },
    /** Whether a file that is no picture shows its contents on the page. */
    open: { default: false },
  },
  content: 'none',
} as const;

/** A callout: a tinted block with an emoji, for a note that should stand out. */
export const calloutConfig = {
  type: 'callout',
  propSchema: {
    emoji: { default: '💡' },
  },
  content: 'inline',
} as const;
