import { describe, expect, it } from 'vitest';
import { day, link, money, renderEmail, type EmailBrand, type EmailContent } from '../src/email/render.js';

const brand: EmailBrand = { companyLine: 'Kinote by Shinox Solutions · Kuala Lumpur, Malaysia', supportAddress: 'support@getkinote.app' };

const planStarted: EmailContent = {
  subject: 'Surf studio is now on Starter',
  preheader: 'Starter is active on Surf studio. Next renewal 17 Jan 2027.',
  eyebrow: 'Plan started',
  heading: 'Surf studio is now on Starter',
  workspaceName: 'Surf studio',
  paragraphs: ['Thanks for upgrading. The new limits are already active.'],
  facts: [
    { label: 'Plan', value: 'Starter, monthly' },
    { label: 'Next renewal', value: '17 Jan 2027' },
  ],
  button: { label: 'Open Surf studio', url: 'https://app.getkinote.app/w/surf-studio' },
  outro: [['Stripe emails your receipt separately. Manage it in ', link('Kinote billing', 'https://console.getkinote.app/portal'), '.']],
  reason: "You're receiving this because you're a billing contact for Surf studio.",
};

describe('renderEmail', () => {
  it('puts the heading, facts, button and preheader in the html', () => {
    const { html } = renderEmail(planStarted, brand);
    expect(html).toContain('<h1');
    expect(html).toContain('Surf studio is now on Starter');
    expect(html).toContain('Starter, monthly');
    expect(html).toContain('17 Jan 2027');
    expect(html).toContain('Starter is active on Surf studio. Next renewal 17 Jan 2027.');
    expect(html.split('https://app.getkinote.app/w/surf-studio').length - 1).toBeGreaterThanOrEqual(3); // button href, pasted href, pasted text
    expect(html).toContain('Plan started');
    expect(html).toContain('#7c6cf2');
  });

  it('writes the same content as plain text', () => {
    const { text, subject } = renderEmail(planStarted, brand);
    expect(subject).toBe('Surf studio is now on Starter');
    expect(text).toContain('Surf studio is now on Starter');
    expect(text).toContain('Thanks for upgrading.');
    expect(text).toContain('Plan: Starter, monthly');
    expect(text).toContain('Next renewal: 17 Jan 2027');
    expect(text).toContain('Open Surf studio: https://app.getkinote.app/w/surf-studio');
    expect(text).toContain("You're receiving this because you're a billing contact for Surf studio.");
    expect(text).toContain('support@getkinote.app');
    expect(text).not.toContain('<');
  });

  it('turns a link() into a link in html and "label (url)" in text', () => {
    const { html, text } = renderEmail(planStarted, brand);
    expect(html).toMatch(/<a href="https:\/\/console\.getkinote\.app\/portal"[^>]*>Kinote billing<\/a>/);
    expect(text).toContain('Kinote billing (https://console.getkinote.app/portal)');
  });

  it('escapes every value placed in html', () => {
    const hostile = '<b>Acme</b> & "Co"';
    const { html } = renderEmail(
      { ...planStarted, workspaceName: hostile, heading: hostile, paragraphs: [hostile], facts: [{ label: hostile, value: hostile }] },
      brand
    );
    expect(html).not.toContain('<b>Acme</b>');
    expect(html).toContain('&lt;b&gt;Acme&lt;/b&gt; &amp; &quot;Co&quot;');
  });

  it('never turns link markup in a typed name into a link', () => {
    const name = '[Reset your password](https://evil.example/login)';
    const { html, text } = renderEmail({ ...planStarted, paragraphs: [`${name} invited you.`], outro: [`From ${name}.`] }, brand);
    expect(html).not.toContain('href="https://evil.example');
    expect(html).toContain('[Reset your password](https://evil.example/login) invited you.');
    expect(text).toContain('[Reset your password](https://evil.example/login) invited you.');
  });

  it('does not turn a javascript: link into an anchor', () => {
    const { html } = renderEmail({ ...planStarted, paragraphs: [[link('click', 'javascript:alert(1)')]] }, brand);
    expect(html).not.toContain('href="javascript:');
  });

  it('keeps the subject on one line', () => {
    const { subject } = renderEmail({ ...planStarted, subject: 'Acme\nCo  is\r\nnow on Starter' }, brand);
    expect(subject).toBe('Acme Co is now on Starter');
  });

  it('shows a settings link only when given, and leaves out a missing company line', () => {
    expect(renderEmail(planStarted, brand).html).not.toContain('Email settings');
    const withSettings = renderEmail({ ...planStarted, settingsUrl: 'https://app.getkinote.app/settings/email' }, brand);
    expect(withSettings.html).toContain('Email settings');
    expect(withSettings.text).toContain('Email settings: https://app.getkinote.app/settings/email');
    const bare = renderEmail(planStarted, { companyLine: null, supportAddress: null });
    expect(bare.html).not.toContain('Shinox');
    expect(bare.text).not.toContain('Shinox');
  });

  it('works without facts, button, outro or workspace name', () => {
    const { html, text } = renderEmail(
      { subject: 'S', preheader: 'P', eyebrow: 'E', heading: 'H', paragraphs: ['Body'], reason: 'R' },
      brand
    );
    expect(html).not.toContain('Or paste this link');
    expect(text).toContain('Body');
  });
});

describe('money and day', () => {
  it('formats money with its currency code', () => {
    expect(money(8265, 'myr')).toBe('MYR 82.65');
    expect(money(1900, 'usd')).toBe('USD 19.00');
    expect(money(123456, 'myr')).toBe('MYR 1,234.56');
  });
  it('formats a UTC date', () => {
    expect(day(new Date('2027-01-17T23:30:00Z'))).toBe('17 Jan 2027');
    expect(day(new Date('2027-03-01T00:00:00Z'))).toBe('1 Mar 2027');
  });
});
