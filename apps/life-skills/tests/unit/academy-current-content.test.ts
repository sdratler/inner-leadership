import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { AcademyCurrentContent } from '../../src/features/group-application/academy-current-content.tsx';
import { AcademyTrip390Page } from '../../src/features/group-application/academy-trip390-page.tsx';
import {
  academyCurrentCopy,
  currentFishingPortal,
} from '../../src/features/group-application/academy-current-copy.ts';
import { academyR2Copy } from '../../src/features/group-application/academy-r2-copy.ts';
import { trip390LearningAssets } from '../../src/features/group-application/academy-trip390-learning-assets.ts';
describe('ALIGNMENT-01 current public presentation', () => {
  it.each(['en', 'he'] as const)(
    'preserves the exact %s pier hero except its authorized CTA text and target',
    (locale) => {
      const render = (currentOffer: boolean) =>
        renderToStaticMarkup(createElement(AcademyTrip390Page, { initialLocale: locale, currentOffer }));
      const hero = (html: string) =>
        html.match(/<section[^>]*aria-labelledby="trip390-title">[\s\S]*?<\/section>/)![0];
      const current = render(true),
        old = render(false),
        normalized = hero(current)
          .replace(currentFishingPortal(locale), '#interest')
          .replace(academyCurrentCopy[locale].reserve, academyR2Copy[locale].hero.interest_cta);
      expect(normalized).toBe(hero(old));
      expect(current).not.toContain('<dialog');
      expect(current).not.toContain('<form');
      expect(old).toContain('<dialog');
      expect(current).not.toContain('data-jlfa-values');
      expect(current).not.toMatch(/\$650|after-school|305-491-6674/);
    },
  );
  it.each(['en', 'he'] as const)(
    'uses accepted %s section order, six images/captions and twelve single-open FAQ controls',
    (locale) => {
      const html = renderToStaticMarkup(createElement(AcademyCurrentContent, { locale })),
        t = academyCurrentCopy[locale];
      const positions = ['past-trips', 'learn', 'about', 'faq'].map((id) => html.indexOf(`id="${id}"`));
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      expect(positions.every((i) => i >= 0)).toBe(true);
      expect(html.match(/data-trip390-skill=/g)).toHaveLength(6);
      expect(html.match(/data-current-faq=/g)).toHaveLength(12);
      for (const [title, body] of t.skills) {
        expect(html).toContain(title);
        expect(html).toContain(body);
      }
      expect(html).toContain(t.bio);
      expect(html).toContain('9–17');
      expect(html).toContain('name="current-fishing-faq"');
      expect(html).toContain('305-427-8909');
      const price = t.questions.find(row => row[0] === 'price')![2];
      for (const value of ['150', '100', '300', '250']) expect(price).toContain(value);
      expect(price).toContain(locale === 'en' ? '$' : 'דולר');
      expect(html).not.toMatch(/Half.day|חצי יום/);
      expect(html).toContain(locale === 'en' ? 'Full-Day Fishing Trip' : 'טיול דיג ליום שלם');
      expect(html).toContain('id="privacy"');
      expect(html).toContain('href="#privacy"');
      expect(html).toContain('id="terms"');
      expect(html).toContain('href="#terms"');
      expect(html).not.toContain('href="#interest"');
      expect(html).not.toContain('I will not bring a smartphone');
    },
  );
  it.each([false, true])(
    'uses registered same-origin skill/portrait paths and only gateway gallery media crosses origin (mainDomain=%s)',
    (mainDomain) => {
      const html = renderToStaticMarkup(createElement(AcademyCurrentContent, { locale: 'en', mainDomain }));
      for (const asset of trip390LearningAssets) {
        const src = mainDomain ? asset.src : 'filePath' in asset ? asset.filePath : asset.src;
        expect(html).toContain(`src="${src}"`);
      }
      expect(html).toContain('src="/groups/people/founder-head.jpg"');
      expect(html).toContain(
        `src="${mainDomain ? 'https://life-skills.bneineviimacademy.org' : ''}/trips/past/night-fishing-2026-11-29-899.webp"`,
      );
      expect(html).toContain('dateTime="2026-11-29"');
      expect(html).toContain('899w');
      expect(html).toContain('Two boys fishing from a wooden pier at night');
      expect(html).not.toContain('autoPlay');
      expect(html).not.toContain('autoplay');
    },
  );
  it.each([false, true])(
    'renders real localized language anchors in the correct main/app mode (%s)',
    (mainDomain) => {
      const html = renderToStaticMarkup(
        createElement(AcademyTrip390Page, { initialLocale: 'en', currentOffer: true, mainDomain }),
      );
      expect(html).toContain(`href="${mainDomain ? '/fishing-academy' : '/en/florida'}"`);
      expect(html).toContain(`href="${mainDomain ? '/he/fishing-academy' : '/he/florida'}"`);
      expect(html).toContain('aria-current="page"');
      expect(html).toContain(currentFishingPortal('en'));
    },
  );
});
