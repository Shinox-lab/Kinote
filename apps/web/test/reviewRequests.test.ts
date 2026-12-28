// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ReviewRequestItem } from '@kinote/contracts';

const api = vi.hoisted(() => ({
  acceptSuggestion: vi.fn(async () => ({})),
  declineSuggestion: vi.fn(async () => ({})),
}));
vi.mock('../src/lib/api.js', () => ({ api, errorMessage: (e: unknown) => String(e) }));
vi.mock('../src/lib/queries.js', () => ({ useRefresh: () => async () => undefined, useSpaceName: () => (o: { spaceName: string }) => o.spaceName }));

import { agentFilterText, requestHeading } from '../src/lib/review.js';
import { ReviewRequest } from '../src/components/ReviewRequest.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (kind: ReviewRequestItem['suggestion']['kind'], canDecide = true): ReviewRequestItem => ({
  suggestion: {
    id: '00000000-0000-4000-8000-0000000000a1',
    documentId: '00000000-0000-4000-8000-0000000000d1',
    kind,
    blockId: null,
    afterBlockId: null,
    proposedMarkdown: kind === 'replace' ? 'Opening hours are 9 to 6.' : null,
    field: null,
    reason: 'Duplicate of the Booking page',
    blockedBy: 'no_edit_access',
    conflictWith: null,
    status: 'open',
    captureId: null,
    proposedBy: { type: 'agent', id: '00000000-0000-4000-8000-0000000000b1', name: 'ABC Clinic bot' },
    createdAt: '2026-12-18T11:00:00.000Z',
  },
  document: {
    id: '00000000-0000-4000-8000-0000000000d1',
    title: 'Old booking notes',
    icon: null,
    kind: 'page',
    spaceId: '00000000-0000-4000-8000-0000000000c1',
    spaceName: 'Clinic',
  },
  canDecide,
});

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  api.acceptSuggestion.mockClear();
  api.declineSuggestion.mockClear();
});

async function render(it: ReviewRequestItem) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const client = new QueryClient();
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(ReviewRequest, { item: it, now: new Date('2026-12-18T12:00:00Z') })));
  });
  return container;
}
const button = (c: HTMLElement, name: string) => [...c.querySelectorAll('button')].find((b) => b.textContent === name);

describe('the agent filter bar', () => {
  test('names the agent', () => {
    expect(agentFilterText('ABC Clinic bot')).toBe('Showing changes from ABC Clinic bot');
    expect(agentFilterText(null)).toBe('Showing changes from one agent');
  });
});

describe('a request item', () => {
  test('a delete request says what, who and why', () => {
    expect(requestHeading(item('archive'))).toBe('Delete ‘Old booking notes’');
    expect(requestHeading(item('replace'))).toBe('Change to ‘Old booking notes’');
  });

  test('shows the agent and reason with Delete and Keep; Delete accepts, Keep declines', async () => {
    const c = await render(item('archive'));
    expect(c.textContent).toContain('ABC Clinic bot');
    expect(c.textContent).toContain('Duplicate of the Booking page');
    expect(c.textContent).toContain('Clinic');
    await act(async () => button(c, 'Delete')!.click());
    expect(api.acceptSuggestion).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000a1');
    await act(async () => button(c, 'Keep')!.click());
    expect(api.declineSuggestion).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000a1');
  });

  test('a change shows its proposed text with Accept and Decline', async () => {
    const c = await render(item('replace'));
    expect(c.textContent).toContain('Opening hours are 9 to 6.');
    expect(button(c, 'Accept')).toBeTruthy();
    expect(button(c, 'Decline')).toBeTruthy();
  });

  test('someone who cannot decide sees no buttons', async () => {
    const c = await render(item('archive', false));
    expect(button(c, 'Delete')).toBeUndefined();
    expect(button(c, 'Keep')).toBeUndefined();
  });
});
