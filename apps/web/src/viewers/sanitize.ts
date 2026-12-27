import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { pictureName } from './markdownPictures.js';

// The one place uploaded content may become markup. A file's text is shown as text (React text nodes)
// everywhere else; where a viewer needs structure (Markdown, DOCX) it comes through here, and only
// what this allow-list names survives: no scripts, styles, forms, embeds, ids, classes or inline styles,
// and links only to http, https or mailto. A picture shows only when the viewer brings it, from an address the viewer made.

const TAGS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'em', 'strong', 'i', 'b', 'u', 's', 'sub', 'sup',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'a',
];
const LINK_SCHEMES = /^(?:https?|mailto):/i;

const NONE: ReadonlyMap<string, string> = new Map();
/** The pictures of the document being cleaned (cleaning never waits, so there is one at a time), and where each goes. */
let pictures = NONE;
let placed = new WeakMap<Element, string>();

let purifier: ReturnType<typeof DOMPurify> | null = null;

function purify() {
  if (purifier) return purifier;
  const instance = DOMPurify(window);
  instance.addHook('uponSanitizeAttribute', (node, attr) => {
    if (attr.attrName !== 'src' && attr.attrName !== 'alt') return;
    const address = node.nodeName === 'IMG' && attr.attrName === 'src' ? pictures.get(attr.attrValue) : undefined;
    if (address) placed.set(node, address);
    // No address in a file is ever kept, whatever it is.
    attr.keepAttr = node.nodeName === 'IMG' && attr.attrName === 'alt';
  });
  instance.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName === 'IMG') {
      const address = placed.get(node);
      if (address) node.setAttribute('src', address);
      else node.remove();
    }
    if (node.nodeName === 'A') {
      node.setAttribute('rel', 'noopener noreferrer nofollow');
      node.setAttribute('target', '_blank');
    } else if (node.hasAttribute('title')) {
      node.removeAttribute('title');
    }
  });
  purifier = instance;
  return instance;
}

/** The most characters of markup one preview will clean; a larger document is offered for download instead. */
export const HTML_LIMIT_CHARS = 2_000_000;

/**
 * HTML reduced to the allow-list above. Text of removed tags is kept, except for scripts, styles and other code-bearing
 * tags. `made`: for each name a picture goes by in the markup, the object address the viewer made; every other picture goes.
 */
export function sanitizeHtml(dirty: string, made: ReadonlyMap<string, string> = NONE): string {
  if (dirty.length > HTML_LIMIT_CHARS) throw new RangeError('The document is too large to preview.');
  pictures = made;
  placed = new WeakMap();
  return purify().sanitize(dirty, {
    ALLOWED_TAGS: made.size > 0 ? [...TAGS, 'img'] : TAGS,
    ALLOWED_ATTR: ['href', 'title', 'src', 'alt'],
    ALLOWED_URI_REGEXP: LINK_SCHEMES,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  });
}

const escapeText = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** What became of the pictures a Markdown file names, by the address it gives them; one in none of these is still looked for. */
export interface MarkdownPictures {
  /** The object addresses made for them. */
  shown: ReadonlyMap<string, string>;
  missing: ReadonlySet<string>;
  unshown: ReadonlySet<string>;
}

function pictureHtml(href: string, words: string, pictures: MarkdownPictures): string {
  if (pictures.shown.has(href)) return `<img src="${escapeText(href)}" alt="${escapeText(words)}">`;
  const name = pictureName(href);
  const say = (what: string, which: string) => `<em>${what}${which && `: ${escapeText(which)}`}</em>`;
  if (/^(https?:)?\/\//i.test(href)) return say('Picture from the web, not shown', words);
  if (pictures.missing.has(href)) return say('Picture not found in this folder', name ?? words);
  if (name === null || pictures.unshown.has(href)) return say('Picture not shown', words || (name ?? ''));
  return escapeText(words);
}

/**
 * Markdown to HTML, then through the allow-list. Raw HTML in it is text to read, not markup to run. `pictures`: what is
 * known of its pictures; without it, only their words show.
 */
export function markdownToHtml(source: string, pictures?: MarkdownPictures): string {
  const marked = new Marked({
    async: false,
    gfm: true,
    renderer: {
      html: ({ text }) => escapeText(text),
      image: ({ href, text }) => (pictures ? pictureHtml(href, text, pictures) : escapeText(text)),
    },
  });
  // Its pictures keep the names the text gives them: `Html` puts the addresses in.
  const names = new Map([...(pictures?.shown.keys() ?? [])].map((name) => [name, name]));
  return sanitizeHtml(marked.parse(source, { async: false }), names);
}
