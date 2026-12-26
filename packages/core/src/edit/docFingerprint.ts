import * as Y from 'yjs';
import { sha256Hex } from '@kinote/shared';

/**
 * Names the exact state of a page document: the same for a document and its stored copy, different after any change,
 * a deletion included. How an edit planned from the stored page is refused when someone typed meanwhile.
 */
export function docFingerprint(doc: Y.Doc): string {
  return sha256Hex(Buffer.from(Y.encodeSnapshotV2(Y.snapshot(doc))).toString('base64'));
}
