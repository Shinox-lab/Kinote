import { describe, test, expect } from 'vitest';
import { safeName, PathAllocator, relativeLink } from '../src/export/paths.js';

/** Export paths must be legal on Windows, macOS and Linux and unique in their folder. */
describe('safeName', () => {
  test('illegal characters become spaces and runs collapse', () => {
    expect(safeName('a/b:c?')).toBe('a b c');
  });
  test('reserved Windows names get a leading underscore', () => {
    expect(safeName('CON')).toBe('_CON');
    expect(safeName('con.txt')).toBe('_con.txt');
  });
  test('trailing dots and spaces go', () => {
    expect(safeName('dots...')).toBe('dots');
  });
  test('an empty result is Untitled, emoji stay', () => {
    expect(safeName('   ')).toBe('Untitled');
    expect(safeName('???')).toBe('Untitled');
    expect(safeName('🙂')).toBe('🙂');
  });
  test('at most 120 characters', () => {
    expect(safeName('x'.repeat(300)).length).toBe(120);
  });
});

describe('PathAllocator', () => {
  test('collisions in a folder get numbered, ignoring case', () => {
    const a = new PathAllocator();
    expect(a.claim('Eng', 'Notes', 'md')).toBe('Eng/Notes.md');
    expect(a.claim('Eng', 'Notes', 'md')).toBe('Eng/Notes (2).md');
    expect(a.claim('Eng', 'notes', 'md')).toBe('Eng/notes (3).md');
  });
  test('the same name in another folder is fine', () => {
    const a = new PathAllocator();
    expect(a.claim('Eng', 'Notes', 'md')).toBe('Eng/Notes.md');
    expect(a.claim('Sales', 'Notes', 'md')).toBe('Sales/Notes.md');
  });
  test('a page file and its children folder do not collide', () => {
    const a = new PathAllocator();
    expect(a.claim('Eng', 'Onboarding', 'md')).toBe('Eng/Onboarding.md');
    expect(a.claim('Eng/Onboarding', 'Laptop', 'md')).toBe('Eng/Onboarding/Laptop.md');
  });
  test('a folder claim at the root has no extension', () => {
    const a = new PathAllocator();
    expect(a.claim('', 'Eng', '')).toBe('Eng');
    expect(a.claim('', 'eng', '')).toBe('eng (2)');
  });
});

describe('relativeLink', () => {
  test('down into a child folder, encoded', () => {
    expect(relativeLink('Eng/Onboarding.md', 'Eng/Onboarding/Laptop setup.md')).toBe('Onboarding/Laptop%20setup.md');
  });
  test('across spaces', () => {
    expect(relativeLink('Eng/A/B.md', 'Sales/C.md')).toBe('../../Sales/C.md');
  });
  test('to itself', () => {
    expect(relativeLink('Eng/A.md', 'Eng/A.md')).toBe('A.md');
  });
  test('up to the parent page', () => {
    expect(relativeLink('Eng/Onboarding/Laptop.md', 'Eng/Onboarding.md')).toBe('../Onboarding.md');
  });
  test('parentheses and # are encoded so Markdown keeps the link whole', () => {
    expect(relativeLink('Eng/A.md', 'Eng/Notes (2) #1.md')).toBe('Notes%20(2)%20%231.md'.replace('(', '%28').replace(')', '%29'));
  });
});
