import type { PartnerFolders } from '@kinote/db';

export interface TemplateTopic {
  key: string;
  title: string;
}

/**
 * The folders every account starts with: pages without text, which Kinote never indexes, so search cannot
 * return them. Parents come before their children.
 */
export const FOLDERS: ReadonlyArray<{ key: keyof PartnerFolders; title: string; slug: string; under: keyof PartnerFolders | null }> = [
  { key: 'topics', title: 'Typed topics', slug: 'typed-topics', under: null },
  { key: 'website', title: 'Website', slug: 'website', under: null },
  { key: 'files', title: 'Files', slug: 'files', under: null },
  { key: 'treatments', title: 'Treatments', slug: 'treatments', under: 'files' },
  { key: 'care_guides', title: 'Care guides', slug: 'care-guides', under: 'files' },
  { key: 'promotions', title: 'Promotions', slug: 'promotions', under: 'files' },
  { key: 'policies', title: 'Policies', slug: 'policies', under: 'files' },
];

const BOTH: TemplateTopic[] = [
  { key: 'about_us', title: 'About us' },
  { key: 'first_visit', title: 'First visit' },
  { key: 'booking', title: 'Booking' },
  { key: 'cancellation_and_late_arrival', title: 'Cancellation and late arrival' },
  { key: 'payment_and_deposits', title: 'Payment and deposits' },
  { key: 'getting_there_and_parking', title: 'Getting there and parking' },
  { key: 'preparing', title: 'Preparing' },
  { key: 'aftercare', title: 'Aftercare' },
  { key: 'what_it_feels_like', title: 'What it feels like' },
  { key: 'how_often_to_come_back', title: 'How often to come back' },
  { key: 'who_it_isnt_for', title: "Who it isn't for" },
  { key: 'pregnancy', title: 'Pregnancy' },
  { key: 'under_18', title: 'Under 18' },
  { key: 'packages_and_refunds', title: 'Packages and refunds' },
  { key: 'privacy', title: 'Privacy' },
];

const CLINIC: TemplateTopic[] = [
  { key: 'who_does_the_treatment_and_their_qualifications', title: 'Who does the treatment, and their qualifications' },
  { key: 'consultation_before_treatment', title: 'Consultation before treatment' },
  { key: 'medicines_and_conditions_to_tell_us_about', title: 'Medicines and conditions to tell us about' },
  { key: 'normal_side_effects_and_when_to_contact_us', title: 'Normal side effects, and when to contact us' },
];

const SALON: TemplateTopic[] = [
  { key: 'patch_tests_and_allergies', title: 'Patch tests and allergies' },
  { key: 'choosing_between_similar_treatments', title: 'Choosing between similar treatments' },
];

/** Every published version, by template. An account keeps the version it was opened with: add versions, never edit one. */
const TEMPLATES: Record<string, Record<number, TemplateTopic[]>> = {
  salon: { 1: [...BOTH, ...SALON] },
  clinic: { 1: [...BOTH, ...CLINIC] },
};

/** The newest version of a template, or null when there is no such template. */
export function currentTemplate(key: string): { key: string; version: number } | null {
  if (!Object.hasOwn(TEMPLATES, key)) return null;
  return { key, version: Math.max(...Object.keys(TEMPLATES[key]!).map(Number)) };
}

export function suggestedTopics(key: string, version: number): TemplateTopic[] {
  return TEMPLATES[key]?.[version] ?? [];
}
