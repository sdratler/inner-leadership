/* eslint-disable @next/next/no-img-element -- consume exact approved photo/logo bytes */
'use client';
import { useEffect, useState } from 'react';
import {
  tripLandingCopy,
  TRIP_LOCKED_LOGO,
  tripLandingUrls,
  type ApprovedTripPhoto,
  type TripLandingLocale,
} from './metadata.ts';
import { AcademyCurrentContent } from '../group-application/academy-current-content.tsx';
import { academyCurrentCopy, currentFishingPortal, currentFishingLogin } from '../group-application/academy-current-copy.ts';
import styles from './landing.module.css';

export type IndividualTripLandingProps = {
  locale: TripLandingLocale;
  publicUrl: string;
  photo: ApprovedTripPhoto;
  signupOpen?: boolean;
};
const copy = {
  en: {
    academy: 'Jewish Leadership Fishing Academy',
    region: 'South Florida',
    eyebrow: 'With Rabbi Shlomo Dratler',
    title: 'Learn to fish. Grow in responsibility.',
    intro:
      'Time on the water. Real skills. A chance for your son to think, try and take responsibility—with Torah at the heart of it.',
    free: 'Free adult account. No payment to register your interest.',
    whatsapp: 'WhatsApp Rabbi Shlomo',
    draft: 'Hi Rabbi Shlomo, I’d like to hear about Fishing Academy trips and possible dates for my boys.',
    expectation:
      'Tell us which dates could work. We’ll confirm the actual trip, pickup and details before you accept a place.',
    heldChoose: 'Ask about dates on WhatsApp',
    heldFree: 'Ask about possible dates. Opening WhatsApp does not confirm a place.',
    heldExpectation: 'Rabbi Shlomo can help with timing, pickup and the next steps.',
    shareTitle: 'Share this public page',
    share: 'Share on WhatsApp',
    copy: 'Copy link',
    copied: 'Link copied.',
    copyFallback: 'Select and copy the public link below.',
    link: 'Public page link',
  },
  he: {
    academy: 'האקדמיה לדיג ולמנהיגות יהודית',
    region: 'דרום פלורידה',
    eyebrow: 'עם הרב שלמה דרטלר',
    title: 'לומדים לדוג. צומחים באחריות.',
    intro: 'זמן ליד המים, מיומנויות אמיתיות והזדמנות לבן שלכם לחשוב, להתנסות ולקחת אחריות — ברוח התורה.',
    free: 'חשבון חינם להורה. אין תשלום על הבעת התעניינות.',
    whatsapp: 'וואטסאפ לרב שלמה',
    draft: 'שלום הרב שלמה, אשמח לשמוע על טיולי האקדמיה לדיג והתאריכים האפשריים לבנים שלי.',
    expectation: 'ספרו לנו אילו תאריכים יכולים להתאים. לפני אישור מקום נסכם את הטיול, האיסוף וכל הפרטים.',
    heldChoose: 'וואטסאפ על תאריכי הטיולים',
    heldFree: 'אפשר לשאול על תאריכים. פתיחת וואטסאפ אינה אישור מקום.',
    heldExpectation: 'הרב שלמה ישמח לעזור בתאריכים, באיסוף ובצעדים הבאים.',
    shareTitle: 'שיתוף העמוד הציבורי',
    share: 'שיתוף בוואטסאפ',
    copy: 'העתקת קישור',
    copied: 'הקישור הועתק.',
    copyFallback: 'אפשר לסמן ולהעתיק את הקישור הציבורי שמופיע כאן.',
    link: 'קישור לעמוד הציבורי',
  },
} as const;

/** Trip-specific approved group-photo hero. Current below-hero copy and the
 * native portal are shared; the existing signup/contact fallback stays here. */
export function IndividualTripLanding({
  locale,
  publicUrl,
  photo,
  signupOpen = false,
}: IndividualTripLandingProps) {
  const imageUrl = new URL(photo.src, publicUrl).href,
    urls = tripLandingUrls({ locale, publicUrl, photo: { ...photo, src: imageUrl } }),
    t = copy[locale];
  const [notice, setNotice] = useState(''),
    [showFallback, setShowFallback] = useState(false);
  const contact = `https://wa.me/13054278909?text=${encodeURIComponent(t.draft)}`,
    entry = signupOpen ? currentFishingPortal(locale) : contact,
    external = signupOpen ? {} : { target: '_blank', rel: 'noopener noreferrer' };
  const invitation = `${tripLandingCopy(locale, signupOpen).invitation} ${urls.publicUrl}`;
  useEffect(() => {
    const sync = () => {
      if (signupOpen && ['#interest', '#academy-form'].includes(window.location.hash))
        window.location.replace(currentFishingPortal(locale));
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [locale, signupOpen]);
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(urls.publicUrl);
      setNotice(t.copied);
      setShowFallback(false);
    } catch {
      setNotice(t.copyFallback);
      setShowFallback(true);
    }
  }
  const sharing = (
    <>
      <div className={styles.compactShare} aria-label={t.shareTitle}>
        <a
          className={styles.secondary}
          href={`https://wa.me/?text=${encodeURIComponent(invitation)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t.share}
        </a>
        <button className={styles.secondary} type="button" onClick={() => void copyLink()}>
          {t.copy}
        </button>
      </div>
      <p className={styles.notice} role="status" aria-live="polite">
        {notice}
      </p>
      {showFallback && (
        <label className={styles.fallback}>
          {t.link}
          <input
            type="text"
            dir="ltr"
            readOnly
            value={urls.publicUrl}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      )}
    </>
  );
  return (
    <main className={styles.page} lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'}>
      <div className={styles.shell}>
        <header className={styles.header}>
          <div className={styles.brand}>
            <img src={TRIP_LOCKED_LOGO} width="76" height="76" alt={t.academy} />
            <div>
              <strong>{t.academy}</strong>
              <span>{t.region}</span>
            </div>
          </div>
          <div className={styles.headerLinks}>
            <nav className={styles.localeNav} aria-label={locale === 'he' ? 'שפת האתר' : 'Website language'}>
              {(['en', 'he'] as const).map((value) => (
                <a
                  key={value}
                  lang={value}
                  aria-current={value === locale ? 'page' : undefined}
                  href={`/${value}/florida/trips`}
                >
                  {value === 'en' ? 'English' : 'עברית'}
                </a>
              ))}
            </nav>
            <a className={styles.parentLogin} href={currentFishingLogin(locale)}>
              {locale === 'he' ? 'כניסה לחשבון' : 'Log in'}
            </a>
            <a className={styles.headerContact} href={contact} target="_blank" rel="noopener noreferrer">
              {t.whatsapp} <span aria-hidden="true">↗</span>
            </a>
          </div>
        </header>
        <section className={styles.hero} aria-labelledby="trip-landing-title">
          <figure className={styles.photo}>
            <div className={styles.photoScene}>
              <img
                src={photo.src}
                width={photo.width}
                height={photo.height}
                alt={photo.alt}
                fetchPriority="high"
                decoding="async"
              />
              <h1 className={styles.photoTitle} id="trip-landing-title" lang="en" dir="ltr">
                <span>Jewish Leadership</span>
                <span>Fishing Academy</span>
              </h1>
              <p className={styles.photoMotto} lang="en" dir="ltr">
                Torah Leadership <span aria-hidden="true">•</span> Self-Governance
              </p>
            </div>
            <figcaption dir="ltr">
              Bass Fishing Seminar <span aria-hidden="true">·</span>{' '}
              <time dateTime="2026-11-22">Sunday Nov 22, 2026</time> <span aria-hidden="true">·</span> Boca
              Raton
            </figcaption>
          </figure>
          <div className={styles.intro}>
            <p className={styles.eyebrow}>{t.eyebrow}</p>
            <h2>{t.title}</h2>
            <p className={styles.pillars} dir="ltr">
              Torah • Fishing • Self-Governance
            </p>
            <p className={styles.lead}>{t.intro}</p>
          </div>
          <div className={styles.heroActions}>
            <a className={styles.primary} href={entry} {...external}>
              {signupOpen ? academyCurrentCopy[locale].reserve : t.heldChoose}
              <span aria-hidden="true">↗</span>
            </a>
            <p className={styles.free}>{signupOpen ? t.free : t.heldFree}</p>
            <p className={styles.expectation}>{signupOpen ? t.expectation : t.heldExpectation}</p>
          </div>
        </section>
      </div>
      <AcademyCurrentContent locale={locale} signupOpen={signupOpen} share={sharing} />
    </main>
  );
}
export const TripLanding = IndividualTripLanding;
