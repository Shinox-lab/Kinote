import { afterEach, describe, expect, test, vi } from 'vitest';
import { closePanel, getPanel, openPanel, panelTabs, subscribePanel } from '../src/lib/panel.js';

afterEach(() => closePanel());

describe('the panel on the right', () => {
  test('one at a time: opening it for something else replaces what was open', () => {
    expect(getPanel()).toBeNull();
    openPanel('page-1', 'comments');
    expect(getPanel()).toEqual({ id: 'page-1', tab: 'comments', changes: false });
    openPanel('file-1', 'details');
    expect(getPanel()).toEqual({ id: 'file-1', tab: 'details', changes: false });
    closePanel();
    expect(getPanel()).toBeNull();
  });
  test('the history can open on what changed', () => {
    openPanel('page-1', 'history', { changes: true });
    expect(getPanel()?.changes).toBe(true);
    openPanel('page-1', 'history');
    expect(getPanel()?.changes).toBe(false);
  });
  test('listeners hear of real changes only', () => {
    const heard = vi.fn();
    const stop = subscribePanel(heard);
    openPanel('page-1', 'details');
    openPanel('page-1', 'details');
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    closePanel();
    expect(heard).toHaveBeenCalledTimes(1);
  });
  test('a file has no comments, and what is missing falls back to the details', () => {
    expect(panelTabs(true)).toEqual(['details', 'comments', 'history']);
    expect(panelTabs(false)).toEqual(['details', 'history']);
  });
});
