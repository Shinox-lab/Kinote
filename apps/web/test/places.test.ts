import { expect, test } from 'vitest';
import { recentPlaces, rememberPlace, writableSpaces, type Place } from '../src/lib/places.js';
import { namePasted } from '../src/lib/pickFolder.js';
import { newId } from '../src/lib/newId.js';
import { waitOf } from '../src/lib/sendFile.js';

test('places are only spaces the person may add to; what is not placed yet is none', () => {
  const space = (id: string, over: object = {}) => ({ id, kind: 'normal' as const, myRole: 'editor' as const, archivedAt: null, ...over });
  const list = [space('a'), space('read', { myRole: 'viewer' }), space('inbox', { kind: 'inbox' }), space('gone', { archivedAt: '2026-01-01T00:00:00Z' }), space('b')];
  expect(writableSpaces(list).map((s) => s.id)).toEqual(['a', 'b']);
  expect(writableSpaces(undefined)).toEqual([]);
});

test('the last four places are kept for each workspace, newest first, each once', () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const place = (n: number): Place => ({ spaceId: 's', parentId: String(n), name: `P${n}`, within: 'Docs' });
  for (const n of [1, 2, 3, 2, 4, 5]) rememberPlace('t', place(n), storage);
  expect(recentPlaces('t', storage).map((p) => p.name)).toEqual(['P5', 'P4', 'P2', 'P3']);
  expect(recentPlaces('other', storage)).toEqual([]);
  kept.set('kinote.places.t', '{broken');
  expect(recentPlaces('t', storage)).toEqual([]);
});

test('a pasted picture is called after when it was pasted; other files keep their names', () => {
  const named = namePasted([new File(['x'], 'image.png'), new File(['x'], 'Image plan.png')], new Date(2026, 11, 27, 9, 5, 3));
  expect(named.map((f) => f.name)).toEqual(['Picture 2026-12-27 09.05.03.png', 'Image plan.png']);
});

test('how long the server asks to wait', () => {
  expect([waitOf('30'), waitOf(null), waitOf('soon'), waitOf('9999')]).toEqual([30_000, 5_000, 5_000, 120_000]);
});

test('ids are the UUIDs the server accepts', () => {
  expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(newId()).not.toBe(newId());
});
