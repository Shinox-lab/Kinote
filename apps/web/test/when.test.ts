import { describe, expect, it } from 'vitest';
import { day, dayName, exactly, when, whenInText } from '../src/lib/when.js';

const now = new Date(2026, 11, 28, 15, 0).getTime();
const at = (...parts: [number, number, number, number?, number?, number?]) => new Date(...(parts as [number, number, number])).toISOString();
const local = (y: number, m: number, d: number, options: Intl.DateTimeFormatOptions) => new Date(y, m, d).toLocaleDateString(undefined, options);

describe('when', () => {
  it('counts minutes, then the hours of today', () => {
    expect(when(at(2026, 11, 28, 14, 59, 30), now)).toBe('Just now');
    expect(when(at(2026, 11, 28, 14, 55), now)).toBe('5 min ago');
    expect(when(at(2026, 11, 28, 14, 1), now)).toBe('59 min ago');
    expect(when(at(2026, 11, 28, 14, 0), now)).toBe('1 h ago');
    expect(when(at(2026, 11, 28, 0, 1), now)).toBe('14 h ago');
  });

  it('names yesterday by the calendar, not by 24 hours', () => {
    expect(when(at(2026, 11, 27, 0, 5), now)).toBe('Yesterday');
    expect(when(at(2026, 11, 27, 23, 0), now)).toBe('Yesterday');
    // Just after midnight a thing of twenty minutes ago is still that.
    expect(when(at(2026, 11, 27, 23, 50), new Date(2026, 11, 28, 0, 10).getTime())).toBe('20 min ago');
  });

  it('gives the day, and the year when it is another', () => {
    expect(when(at(2026, 11, 12, 9), now)).toBe(local(2026, 11, 12, { day: 'numeric', month: 'short' }));
    expect(when(at(2025, 11, 12, 9), now)).toBe(local(2025, 11, 12, { day: 'numeric', month: 'short', year: 'numeric' }));
  });

  it('gives a time ahead its day, and a clock a little ahead "Just now"', () => {
    expect(when(at(2026, 11, 30, 9), now)).toBe(local(2026, 11, 30, { day: 'numeric', month: 'short' }));
    expect(when(at(2026, 11, 28, 15, 0, 40), now)).toBe('Just now');
    expect(when(at(2026, 11, 28, 20, 0), now)).toBe('Today');
  });

  it('reads right inside a sentence', () => {
    expect(whenInText(at(2026, 11, 28, 14, 59, 30), now)).toBe('just now');
    expect(whenInText(at(2026, 11, 27, 9), now)).toBe('yesterday');
    expect(whenInText(at(2026, 11, 28, 14, 55), now)).toBe('5 min ago');
  });

  it('names the day of a group, however recent', () => {
    expect(dayName(at(2026, 11, 28, 14, 59, 30), now)).toBe('Today');
    // Just after midnight, last evening is yesterday.
    expect(dayName(at(2026, 11, 27, 23, 50), new Date(2026, 11, 28, 0, 10).getTime())).toBe('Yesterday');
    expect(dayName(at(2026, 11, 12, 9), now)).toBe(local(2026, 11, 12, { day: 'numeric', month: 'short' }));
  });

  it('says nothing for what is no time', () => {
    expect(when('not a date', now)).toBe('');
    expect(exactly('not a date')).toBe('');
    expect(day('not a date')).toBe('');
  });

  it('gives the exact time and the plain day', () => {
    expect(exactly(at(2026, 11, 12, 9, 30))).toBe(new Date(2026, 11, 12, 9, 30).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
    expect(day(at(2026, 11, 12, 9))).toBe(local(2026, 11, 12, { day: 'numeric', month: 'short', year: 'numeric' }));
  });
});
