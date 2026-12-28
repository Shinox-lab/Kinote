import { describe, expect, test } from 'vitest';
import { batchLine, reduceUploads, statusLine, toStart, type UploadAction, type UploadItem } from '../src/lib/uploadQueue.js';

function item(over: Partial<UploadItem> = {}): UploadItem {
  return { id: 'u1', kind: 'file', name: 'report.pdf', size: 100, sent: 0, place: 'Docs', status: 'waiting', documentId: null, message: null, tries: 0, canRetry: true, ...over };
}
const run = (state: UploadItem[], ...actions: UploadAction[]) => actions.reduce((s, a) => reduceUploads(s, a), state);
const many = (n: number) => Array.from({ length: n }, (_, i) => item({ id: String(i), name: `${i}.txt` }));

describe('the upload queue', () => {
  test('three go at a time, and the next starts when one is over', () => {
    let state = run([], { type: 'add', items: many(5) });
    expect(toStart(state).map((i) => i.id)).toEqual(['0', '1', '2']);
    state = run(state, { type: 'start', id: '0' }, { type: 'start', id: '1' }, { type: 'start', id: '2' });
    expect(toStart(state)).toEqual([]);
    state = run(state, { type: 'stored', id: '1', documentId: 'd', unchanged: false });
    expect(toStart(state).map((i) => i.id)).toEqual(['3']);
  });

  test('one that is refused, or already here, does not hold back the others', () => {
    const state = run(
      many(4),
      { type: 'start', id: '0' },
      { type: 'start', id: '1' },
      { type: 'fail', id: '0', message: 'No.' },
      { type: 'stored', id: '1', documentId: 'd', unchanged: true }
    );
    expect(state.map((i) => i.status)).toEqual(['failed', 'duplicate', 'waiting', 'waiting']);
    expect(statusLine(state[0]!)).toBe('No.');
    expect(statusLine(state[1]!)).toBe('Already here');
  });

  test('cancelling takes it off the list; what comes back late changes nothing', () => {
    const state = run(many(2), { type: 'start', id: '0' }, { type: 'remove', id: '0' }, { type: 'progress', id: '0', sent: 5 }, { type: 'fail', id: '0', message: 'late' });
    expect(state.map((i) => i.id)).toEqual(['1']);
  });

  test('a lost connection is tried twice more, then waits for the person', () => {
    let state = run([item()], { type: 'start', id: 'u1' }, { type: 'progress', id: 'u1', sent: 40 }, { type: 'lost', id: 'u1', message: 'Offline.' });
    expect(state[0]).toMatchObject({ status: 'waiting', tries: 1, sent: 0 });
    state = run(state, { type: 'start', id: 'u1' }, { type: 'lost', id: 'u1', message: 'Offline.' }, { type: 'start', id: 'u1' }, { type: 'lost', id: 'u1', message: 'Offline.' });
    expect(state[0]).toMatchObject({ status: 'failed', message: 'Offline.' });
    state = run(state, { type: 'retry', id: 'u1' });
    expect(state[0]).toMatchObject({ status: 'waiting', tries: 0, message: null });
  });

  test('told to wait, it goes back in line and that is not counted as a try', () => {
    const state = run([item()], { type: 'start', id: 'u1' }, { type: 'pushBack', id: 'u1' });
    expect(state[0]).toMatchObject({ status: 'waiting', tries: 0 });
  });

  test('what cannot ever work offers no retry', () => {
    const state = run([item({ status: 'failed', canRetry: false, message: 'Too big.' })], { type: 'retry', id: 'u1' });
    expect(state[0]!.status).toBe('failed');
  });

  test('finished ones leave; failed ones stay until dismissed', () => {
    let state = run([item({ id: 'a', status: 'done' }), item({ id: 'b', status: 'failed' }), item({ id: 'c', status: 'duplicate' }), item({ id: 'd' })], { type: 'clearFinished' });
    expect(state.map((i) => i.id)).toEqual(['b', 'd']);
    state = run(state, { type: 'remove', id: 'b' });
    expect(state.map((i) => i.id)).toEqual(['d']);
  });
});

describe('the line for the whole batch', () => {
  const line = (items: UploadItem[]) => batchLine(items).text;

  test('counts files and the bytes sent', () => {
    const items = many(12).map((i, n) => (n < 3 ? { ...i, status: 'done' as const } : n === 3 ? { ...i, status: 'uploading' as const, sent: 96 } : i));
    expect(line(items)).toBe('Uploading 4 of 12 · 33%');
    expect(line([item({ status: 'uploading', sent: 35 })])).toBe('Uploading report.pdf · 35%');
  });

  test('never says 100% while something is still going', () => {
    expect(line([item({ status: 'uploading', sent: 100 })])).toBe('Uploading report.pdf · 99%');
    expect(line([item({ status: 'uploading', size: 0 })])).toBe('Uploading report.pdf · 0%');
  });

  test('says how it ended', () => {
    expect(line([item({ status: 'done' })])).toBe('report.pdf uploaded');
    expect(line([item({ status: 'duplicate' })])).toBe('report.pdf is already here');
    expect(line([item({ status: 'done' }), item({ status: 'duplicate' })])).toBe('1 uploaded, 1 already here');
    expect(line([item({ status: 'done' }), item({ status: 'done' }), item({ status: 'failed' })])).toBe('2 uploaded, 1 not uploaded');
    expect(line([item({ status: 'failed' })])).toBe('report.pdf was not uploaded');
  });
});
