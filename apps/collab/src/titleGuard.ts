import type * as Y from 'yjs';
import { resolveOriginActor } from './origin.js';

/** The origin of the guard's own repairs: no actor, so they are never attributed. */
const REPAIR = Symbol('title-guard');

/**
 * Keeps the title of a partner account's folder: a person's change is put back at once, for everyone who has the page
 * open. What the partner's key sets becomes the title to keep. The page's text is not touched.
 */
export function guardTitle(doc: Y.Doc, storedTitle: string): void {
  const meta = doc.getMap<unknown>('meta');
  let kept = meta.get('title') ?? storedTitle;
  meta.observe((event, tx) => {
    if (tx.origin === REPAIR || !event.keysChanged.has('title')) return;
    if (resolveOriginActor(tx.origin)?.actorType === 'agent') {
      kept = meta.get('title') ?? kept;
      return;
    }
    if (meta.get('title') !== kept) doc.transact(() => void meta.set('title', kept), REPAIR);
  });
}
