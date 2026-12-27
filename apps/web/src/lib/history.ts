import type { VersionListItem, VersionReason, VersionStatus, VersionSummary } from '@kinote/contracts';
import { authorLabel, type AuthorLabel } from './wiki.js';

// Pure helpers behind the history: labels for the contract's version
// enums, who made a version, and which two versions to compare first.

const STATUS: Record<VersionStatus, string> = {
  extracting: 'Its text is being read',
  pending_review: 'Waiting for review',
  indexing: 'Saved',
  indexed: 'In search',
  superseded: 'Older',
  rejected: 'Not approved',
  withdrawn: 'Not in search',
  failed: 'Saved, but not in search',
  stored: 'Saved',
};

const REASON: Record<VersionReason, string> = {
  quiet: 'Saved while writing',
  submit: 'Saved by hand',
  agent: 'Agent change',
  restore: 'Restored',
  upload: 'Uploaded',
  source: 'Synced from a source',
  transcript: 'Transcript',
  capture: 'From a capture',
};

export function versionStatusLabel(status: VersionStatus): string {
  return STATUS[status];
}

export function versionReasonLabel(reason: VersionReason): string {
  return REASON[reason];
}

/** Who made a version: "You", or the name the server sent with it (a member, an agent, "System", "Former member"). */
export function versionWho(
  version: Pick<VersionListItem, 'createdByType' | 'createdBy' | 'createdByName'>,
  selfId: string | null
): AuthorLabel {
  if (version.createdByType === 'connector') return { name: version.createdByName, isAgent: false };
  return authorLabel(
    { type: version.createdByType, id: version.createdBy, name: version.createdByName },
    new Map(),
    selfId
  );
}

/** The versions someone who only reads is shown: what was published, not what waited, failed or was turned down. */
export function publishedVersions<V extends Pick<VersionListItem, 'status' | 'indexedAt'>>(versions: readonly V[]): V[] {
  return versions.filter((v) => v.status === 'indexed' || v.status === 'stored' || (v.status === 'superseded' && v.indexedAt !== null));
}

/** The first comparison to offer: the second newest version against the newest (the list is newest first). */
export function defaultComparison(versions: readonly Pick<VersionSummary, 'number'>[]): { from: number; to: number } | null {
  return versions.length >= 2 ? { from: versions[1].number, to: versions[0].number } : null;
}
