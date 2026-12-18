import { describe, test, expect } from 'vitest';
import type { DrawingElement } from '@kinote/contracts';
import { renderDrawingSvg } from '../src/export/drawingSvg.js';

const base = { version: 1, versionNonce: 1, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false };

/** Drawings go out as SVG beside their .excalidraw file, so other tools can show them. */
describe('renderDrawingSvg', () => {
  test('renders a rectangle and a text element', async () => {
    const elements = [
      { ...base, id: 'r1', index: 'a0', type: 'rectangle', x: 0, y: 0, width: 100, height: 50 },
      { ...base, id: 't1', index: 'a1', type: 'text', x: 10, y: 10, width: 60, height: 25, text: 'Hello', originalText: 'Hello', fontSize: 20, fontFamily: 5, textAlign: 'left', verticalAlign: 'top', containerId: null, autoResize: true, lineHeight: 1.25 },
    ] as unknown as DrawingElement[];
    const svg = await renderDrawingSvg(elements);
    expect(svg).not.toBeNull();
    expect(svg!.startsWith('<svg')).toBe(true);
    expect(svg).toMatch(/<rect|<path/);
    expect(svg).toContain('Hello');
  }, 30_000);

  test('returns null for garbage', async () => {
    await expect(renderDrawingSvg([{ id: 'x' } as unknown as DrawingElement])).resolves.toBeNull();
  }, 30_000);
});
