/** README.md at the top of an export zip: what it is, and how to open it in other tools. */
export function exportReadme(o: { workspaceName: string; exportedAt: Date; adminName: string }): string {
  const date = o.exportedAt.toISOString().slice(0, 10);
  return `# ${o.workspaceName}: Kinote export

Exported by ${o.adminName} on ${date}. One folder per space; each page is a Markdown (\`.md\`) file, and a page's
sub-pages, files and drawings are in the folder of the same name beside it. Links between pages are relative paths, so
they keep working wherever you unzip this. Each page's details (its Kinote id, status, author, dates and, for a
collection's rows, their fields) are in the YAML front matter at its top. A collection's rows are also in a \`.csv\`
beside it. Drawings are \`.excalidraw\` files, with an \`.svg\` picture where one could be drawn. \`comments.json\` in a
space folder holds its comment threads, and \`manifest.json\` lists everything, for importing back into Kinote.

## Open in Obsidian

Unzip this file, then in Obsidian choose **Open folder as vault** and pick the unzipped folder. Front matter shows as
each note's properties. To open the drawings in Obsidian, install the Excalidraw plugin.

## Import into Notion

In Notion, open **Settings → Import**, choose **Text & Markdown** (or **Markdown & CSV**), and upload this zip file as it
is. Notion keeps the folders as nested pages.
`;
}
