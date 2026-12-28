import type { UpdateItem } from '@kinote/contracts';

// Wording for the sidebar's Updates feed. The server decides what happened
// (the status); this only turns it into a short sentence.

/** "Aisha changed Leave policy": the actor and the rest of the sentence, kept apart so the actor can be styled. */
export function updateSentence(item: UpdateItem, selfId: string | null): { who: string; what: string } {
  const isSelf = item.actor.type === 'user' && selfId !== null && item.actor.id === selfId;
  return { who: isSelf ? 'You' : item.actor.name, what: whatHappened(item) };
}

function whatHappened(item: UpdateItem): string {
  const { title, kind } = item.document;
  const did =
    kind === 'page' ? (item.number <= 1 ? `wrote ${title}` : `changed ${title}`) : item.actor.type === 'system' ? `synced ${title}` : item.number <= 1 ? `uploaded ${title}` : `replaced ${title}`;
  switch (item.status) {
    case 'pending_review':
      return `${did} and sent it for review`;
    // Turned down and taken out of search are things that happened TO the author's change, not by them.
    case 'rejected':
      return `had a change to ${title} not approved`;
    case 'withdrawn':
      return `had ${title} taken out of search`;
    case 'failed':
      return `${did}. It is not in search`;
    default:
      return did;
  }
}
