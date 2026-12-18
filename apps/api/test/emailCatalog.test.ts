import { describe, expect, it } from 'vitest';
import { EMAIL_SAMPLES, renderEmail } from '@kinote/shared';

const brand = { companyLine: 'Kinote by Shinox Solutions · Kuala Lumpur, Malaysia', supportAddress: 'support@getkinote.app' };

describe('every email Kinote sends', () => {
  const ids = Object.keys(EMAIL_SAMPLES);

  it('has samples', () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  it.each(ids)('%s renders a complete subject, preheader, text and html', (id) => {
    const content = EMAIL_SAMPLES[id]!;
    const { subject, text, html } = renderEmail(content, brand);
    expect(subject.trim()).not.toBe('');
    expect(subject).not.toMatch(/\n/);
    expect(content.preheader.trim()).not.toBe('');
    expect(text.trim()).not.toBe('');
    expect(html.trim()).not.toBe('');
    for (const part of [subject, text, html]) {
      expect(part).not.toMatch(/undefined|NaN|\{\{/);
    }
  });

  it.each(ids)('%s has only absolute links, each also in the text part', (id) => {
    const { text, html } = renderEmail(EMAIL_SAMPLES[id]!, brand);
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, '&'));
    for (const href of hrefs) {
      expect(href).toMatch(/^(https:\/\/|http:\/\/localhost|mailto:)/);
      expect(text).toContain(href.replace(/^mailto:/, ''));
    }
  });
});
