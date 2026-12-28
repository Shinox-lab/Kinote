import { describe, expect, test } from 'vitest';
import { parsePreviewSearch } from '../src/lib/usePreview.js';

describe('the file shown over a screen', () => {
  const id = '6a5b1a52-2f0c-4a57-9d0e-3a2f4b1c9d8e';
  test('is a file id in the address, and nothing else', () => {
    expect(parsePreviewSearch({ preview: id.toUpperCase() })).toEqual({ preview: id });
    expect(parsePreviewSearch({ preview: 'javascript:alert(1)' })).toEqual({});
    expect(parsePreviewSearch({ preview: 12 })).toEqual({});
    expect(parsePreviewSearch({})).toEqual({});
  });
});
