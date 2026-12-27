import { describe, expect, test } from 'vitest';
import type { UpdateItem } from '@kinote/contracts';
import { updateSentence } from '../src/lib/updates.js';

const ME = '8d1c2b0e-6d2c-4a52-9c83-8f1f7c2b1a77';

function item(over: Omit<Partial<UpdateItem>, 'actor'> & { actor?: Partial<UpdateItem['actor']> } = {}): UpdateItem {
  const { actor, ...rest } = over;
  return {
    versionId: '8d1c2b0e-6d2c-4a52-9c83-8f1f7c2b1a44',
    number: 2,
    status: 'indexed',
    reason: 'submit',
    createdAt: '2026-10-19T10:00:00.000Z',
    document: {
      id: '8d1c2b0e-6d2c-4a52-9c83-8f1f7c2b1a55',
      title: 'Leave policy',
      kind: 'page' as const,
      spaceId: '8d1c2b0e-6d2c-4a52-9c83-8f1f7c2b1a66',
      spaceName: 'Handbook',
    },
    actor: { type: 'user', id: '9a1c2b0e-6d2c-4a52-9c83-8f1f7c2b1a99', name: 'Aisha', ...actor },
    ...rest,
  };
}

describe('updateSentence', () => {
  test('says in plain words what happened to a page', () => {
    expect(updateSentence(item({ status: 'pending_review' }), ME)).toEqual({
      who: 'Aisha',
      what: 'changed Leave policy and sent it for review',
    });
    expect(updateSentence(item({ status: 'indexed' }), ME)).toEqual({
      who: 'Aisha',
      what: 'changed Leave policy',
    });
    expect(updateSentence(item({ status: 'rejected' }), ME).what).toBe('had a change to Leave policy not approved');
    expect(updateSentence(item({ status: 'withdrawn' }), ME).what).toBe('had Leave policy taken out of search');
    expect(updateSentence(item({ status: 'failed' }), ME).what).toBe('changed Leave policy. It is not in search');
    expect(updateSentence(item({ number: 1 }), ME).what).toBe('wrote Leave policy');
  });

  test("the viewer's own versions read as You", () => {
    expect(updateSentence(item({ actor: { id: ME, name: 'Aisha' } }), ME).who).toBe('You');
    expect(updateSentence(item({ actor: { id: ME } }), null).who).toBe('Aisha');
  });

  test('an agent keeps its name and a connector reads as System', () => {
    expect(updateSentence(item({ actor: { type: 'agent', id: 'a1', name: 'Support bot' } }), ME).who).toBe('Support bot');
    expect(updateSentence(item({ actor: { type: 'system', id: null, name: 'System' } }), ME).who).toBe('System');
  });

  test('a system actor is never mistaken for the viewer', () => {
    expect(updateSentence(item({ actor: { type: 'system', id: null, name: 'System' } }), null).who).toBe('System');
  });
});

describe('updateSentence for files', () => {
  const file = (over: Parameters<typeof item>[0] = {}) =>
    item({ ...over, document: { ...item().document, title: 'Report.pdf', kind: 'file' as const } });

  test('the first version is an upload and a later one a replacement', () => {
    expect(updateSentence(file({ number: 1, status: 'indexed' }), ME).what).toBe('uploaded Report.pdf');
    expect(updateSentence(file({ number: 1, status: 'pending_review' }), ME).what).toBe('uploaded Report.pdf and sent it for review');
    expect(updateSentence(file({ number: 3, status: 'indexed' }), ME).what).toBe('replaced Report.pdf');
    expect(updateSentence(file({ number: 3, status: 'pending_review' }), ME).what).toBe('replaced Report.pdf and sent it for review');
  });

  test('a connector syncs the file', () => {
    const sys = { type: 'system' as const, id: null, name: 'System · Reports' };
    expect(updateSentence(file({ number: 1, actor: sys }), ME)).toEqual({ who: 'System · Reports', what: 'synced Report.pdf' });
    expect(updateSentence(file({ number: 4, actor: sys }), ME).what).toBe('synced Report.pdf');
  });

  test('not approved, taken out of search and failed', () => {
    expect(updateSentence(file({ number: 2, status: 'rejected' }), ME).what).toBe('had a change to Report.pdf not approved');
    expect(updateSentence(file({ number: 2, status: 'withdrawn' }), ME).what).toBe('had Report.pdf taken out of search');
    expect(updateSentence(file({ number: 2, status: 'failed' }), ME).what).toBe('replaced Report.pdf. It is not in search');
  });
});
