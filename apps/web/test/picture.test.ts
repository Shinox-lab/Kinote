import { describe, expect, test } from 'vitest';
import { clampWidth, isPictureName, pastedText, widthAfter } from '../src/lib/picture.js';

const png = new File(['x'], 'image.png', { type: 'image/png' });
/** A clipboard with these words, and these files. */
const clipboard = (words: Record<string, string>, files: File[] = []) =>
  ({ files, types: [...Object.keys(words), ...(files.length ? ['Files'] : [])], getData: (t: string) => words[t] ?? '' }) as unknown as DataTransfer;

describe('what a paste is', () => {
  test.each([
    ['words alone', clipboard({ 'text/plain': 'Hello' }), 'other'],
    ['nothing', clipboard({}), 'other'],
    ['a screenshot', clipboard({}, [png]), 'files'],
    ['a picture copied in a browser', clipboard({ 'text/html': '<meta charset="utf-8"><img src="https://a.test/x.png" alt="A cat">' }, [png]), 'files'],
    ['words copied in Word', clipboard({ 'text/plain': 'Rent is due', 'text/html': '<html><head><style>p{color:red}</style></head><body><p>Rent is&nbsp;due</p></body></html>', 'text/rtf': '{}' }, [png]), 'text'],
    ['a picture copied in Word', clipboard({ 'text/plain': ' ', 'text/html': '<html><head><style>p{margin:0}</style><!--[if gte mso 9]><xml>12</xml><![endif]--></head><body><p><img src="file:///C:/x.png">&nbsp;</p></body></html>' }, [png]), 'files'],
    ['cells copied in Excel', clipboard({ 'text/plain': 'a\tb', 'text/html': '<table><tr><td>a</td><td>b</td></tr></table>' }, [png]), 'text'],
    ['a file copied in a file manager', clipboard({}, [new File(['x'], 'Lease.pdf')]), 'files'],
    ['the same, with its name as words', clipboard({ 'text/plain': 'Lease.pdf' }, [new File(['x'], 'Lease.pdf')]), 'files'],
    ['the same, with its path as words', clipboard({ 'text/plain': 'file:///home/a/My%20Lease.pdf\n/home/a/Rent.txt' }, [new File(['x'], 'My Lease.pdf'), new File(['x'], 'Rent.txt')]), 'files'],
    ['words with a picture and no HTML', clipboard({ 'text/plain': 'Look at this' }, [png]), 'text'],
  ])('%s', (_, data, expected) => expect(pastedText(data)).toBe(expected));
});

describe('the size of a picture', () => {
  test('is ten to a hundred percent, whole', () => {
    expect([5, 10, 33.4, 100, 240, Number.NaN].map(clampWidth)).toEqual([10, 10, 33, 100, 100, 100]);
  });
  test('follows the edge that is dragged; a centred one grows at both', () => {
    const start = { width: 300, column: 600 };
    expect(widthAfter(start, 60, 'right', 'left')).toBe(60);
    expect(widthAfter(start, 60, 'left', 'left')).toBe(40);
    expect(widthAfter(start, 60, 'right', 'center')).toBe(70);
    expect(widthAfter(start, -900, 'right', 'left')).toBe(10);
  });
});

test('a picture by its name', () => {
  expect(['a.PNG', 'b.jpeg', 'c.pdf', 'png', 'd.svg'].map(isPictureName)).toEqual([true, true, false, false, false]);
});
