import { isDrawingElement, type DrawingElement } from '@kinote/contracts';

/**
 * Draws a drawing's scene as SVG markup for an export, with Excalidraw's
 * `exportScene` from `@excalidraw/utils` (the build meant for use outside the
 * browser) and a jsdom document to build the SVG in. Fonts are not inlined:
 * the worker serves no fonts, so text shows in the reader's fallback font.
 * Null when the scene has no drawable element or cannot be drawn: the export then ships only the
 * `.excalidraw` file, with a warning.
 */
export async function renderDrawingSvg(elements: DrawingElement[]): Promise<string | null> {
  const live = elements.filter((e) => isDrawingElement(e) && !e.isDeleted);
  if (live.length === 0) return null;
  try {
    const { exportScene, document } = await excalidraw();
    const svg = (await exportScene({
      type: 'svg',
      data: {
        elements: live,
        appState: { exportBackground: true, viewBackgroundColor: '#ffffff' },
        files: null,
      },
      config: { padding: 10, skipInliningFonts: true, environment: { document } },
    } as never)) as unknown as { outerHTML: string };
    return svg.outerHTML.replace(/&nbsp;/g, '&#160;');
  } catch (err) {
    if (process.env.KINOTE_DEBUG_SVG) console.error(err);
    return null;
  }
}

type Loaded = { exportScene: (typeof import('@excalidraw/utils'))['exportScene']; document: Document };
let loading: Promise<Loaded> | null = null;

/** `@excalidraw/utils` and one jsdom document, loaded once per process on first use. */
function excalidraw(): Promise<Loaded> {
  loading ??= (async () => {
    const { JSDOM } = await import('jsdom');
    const { window } = new JSDOM('<!doctype html><html><body></body></html>');
    const { exportScene } = await import('@excalidraw/utils');
    return { exportScene, document: window.document };
  })();
  return loading;
}
