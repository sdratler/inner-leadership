import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import Page, {generateMetadata} from '../../src/app/[locale]/florida/trips/keys/page.tsx';
import {sundayInquiryCopy} from '../../src/features/individual-trips/sunday-inquiry-copy.ts';

afterEach(() => vi.unstubAllEnvs());
it.each(['en', 'he'] as const)('serves only the short, locale-specific adult inquiry in %s', async locale => {
  vi.stubEnv('LS_INDIVIDUAL_TRIPS_ENABLED', 'true');
  vi.stubEnv('LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED', 'true');
  const props = {params: Promise.resolve({locale})};
  await expect(Page(props)).rejects.toThrow();
  vi.stubEnv('LS_SUNDAY_KEYS_INQUIRY_ENABLED', 'true');
  const html = renderToStaticMarkup(await Page(props));
  expect(html).toContain(sundayInquiryCopy[locale].title);
  expect(html).toContain(sundayInquiryCopy[locale].noDates);
  expect(html).toContain('name="adultEmail"');
  expect(html).toContain('name="pickupArea"');
  expect(html).toContain('name="reply"');
  expect(html).toContain('/en/florida/trips/keys');
  expect(html).toContain('/he/florida/trips/keys');
  expect(html).toContain(`/${locale}/login?next=${encodeURIComponent('/'+locale+'/trips')}`);
  expect(html).not.toMatch(/checked=""|name="(?:child|departureId|phone|marketing|guardianName)"/);
  expect((await generateMetadata(props)).robots.index).toBe(false);
});
