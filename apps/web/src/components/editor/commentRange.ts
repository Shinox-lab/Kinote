import type { EditorState } from 'prosemirror-state';

/** What a comment started from the panel is about: the words selected, or else the line the cursor is in, or the nearest above it (then below it) with words. */
export function commentRange({ doc, schema, selection }: EditorState): { from: number; to: number } | null {
  const mark = schema.marks.comment;
  const lines: { from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent.trim() !== '' && (!mark || node.type.allowsMarkType(mark))) lines.push({ from: pos + 1, to: pos + 1 + node.content.size });
  });
  const { from, to } = selection;
  if (lines.some((l) => from < l.to && to > l.from) && doc.textBetween(from, to).trim() !== '') return { from, to };
  return lines.filter((l) => l.from <= from).at(-1) ?? lines[0] ?? null;
}
