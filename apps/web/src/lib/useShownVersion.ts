import type { FileDetails, FileVersion } from '@kinote/contracts';
import { publishedVersionId } from './fileUi.js';
import { useFileVersions, useSpaces } from './queries.js';

/** The version on screen: the one asked for (editors only, and only if it exists), else the published one. */
export function useShownVersion(file: FileDetails | undefined, wanted?: string) {
  const { data: spaces = [] } = useSpaces();
  const role = file ? (spaces.find((s) => s.id === file.spaceId)?.myRole ?? null) : null;
  const editor = role === 'editor' || role === 'reviewer' || role === 'admin';
  const { data: versions } = useFileVersions(file?.id ?? '', file !== undefined && editor && wanted !== undefined);
  if (!file) return { role, shown: null as FileVersion | null };
  const asked = editor && wanted !== undefined ? versions?.find((v) => v.id === wanted) : undefined;
  const id = asked?.id ?? publishedVersionId(file, role);
  const shown = [asked, file.latestVersion, file.publishedVersion, file.indexedVersion].find((v) => v && v.id === id) ?? null;
  return { role, shown };
}
