import { fileControls } from './fileUi.js';
import { useFile, useSpaces } from './queries.js';

/** A file with its space, what the person is in it, and what they may do with it: the file's {@link usePageView}. */
export function useFileView(fileId: string) {
  const { data: spaces = [] } = useSpaces();
  const { data: file, error, isPending } = useFile(fileId);
  const space = file ? spaces.find((s) => s.id === file.spaceId) : undefined;
  const role = space?.myRole ?? null;
  const controls = file
    ? fileControls({
        role,
        spaceArchived: (space?.archivedAt ?? null) !== null,
        archived: file.archivedAt !== null,
        inbox: space?.kind === 'inbox',
        placement: file.placement,
        sourceDeleted: file.sourceDeletedAt !== null,
        badge: file.badge,
      })
    : null;
  return { file, error, isPending, spaces, space, role, controls };
}
