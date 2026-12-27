import { describe, expect, it } from 'vitest';
import { nameTab, tabTitle } from '../src/lib/tabTitle.js';

describe('tab titles', () => {
  it('is the name of what is open, and Kinote', () => {
    expect(tabTitle()).toBe('Kinote');
    const page = nameTab('Lease 2026');
    expect(tabTitle()).toBe('Lease 2026 · Kinote');
    page.drop();
    expect(tabTitle()).toBe('Kinote');
  });

  it('is what lies on top while it is open, whichever changes meanwhile', () => {
    const folder = nameTab('Contracts');
    const preview = nameTab('Lease 2026.pdf');
    expect(tabTitle()).toBe('Lease 2026.pdf · Kinote');
    folder.rename('Contracts 2026');
    expect(tabTitle()).toBe('Lease 2026.pdf · Kinote');
    preview.drop();
    expect(tabTitle()).toBe('Contracts 2026 · Kinote');
    folder.drop();
  });

  it('is Kinote while the name is not known yet', () => {
    const page = nameTab('Lease');
    page.rename(undefined);
    expect(tabTitle()).toBe('Kinote');
    page.rename('  ');
    expect(tabTitle()).toBe('Untitled · Kinote');
    page.drop();
  });
});
