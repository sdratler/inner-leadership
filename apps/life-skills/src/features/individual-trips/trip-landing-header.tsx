/* eslint-disable @next/next/no-img-element -- the public header uses the locked Fishing logo */
import { TRIP_LOCKED_LOGO, tripParentLoginUrl, type TripLandingLocale } from './metadata.ts';
import styles from './landing.module.css';

const copy = {
  en: {academy: 'Jewish Leadership Fishing Academy', region: 'South Florida', whatsapp: 'WhatsApp Rabbi Shlomo'},
  he: {academy: 'האקדמיה לדיג ולמנהיגות יהודית', region: 'דרום פלורידה', whatsapp: 'וואטסאפ לרב שלמה'},
} as const;

export function TripLandingHeader({ locale, sunday = false, contact }: {
  locale: TripLandingLocale; sunday?: boolean; contact?: string;
}) {
  const t = copy[locale];
  return <header className={sunday ? `${styles.header} ${styles.sundayHeader}` : styles.header}>
    <div className={styles.brand}>
      <img src={TRIP_LOCKED_LOGO} width="76" height="76" alt={t.academy} />
      <div><strong>{t.academy}</strong><span>{t.region}</span></div>
    </div>
    <div className={styles.headerLinks}>
      <nav className={styles.localeNav} aria-label={locale === 'he' ? 'שפת האתר' : 'Website language'}>
        {(['en', 'he'] as const).map(value => <a
          key={value} lang={value} aria-current={value === locale ? 'page' : undefined}
          href={`/${value}/florida/trips${sunday ? '/keys' : ''}`}
        >{value === 'en' ? 'English' : 'עברית'}</a>)}
      </nav>
      <a className={styles.parentLogin} href={tripParentLoginUrl(locale)}>
        {locale === 'he' ? 'כניסה לחשבון' : 'Log in'}
      </a>
      {contact && <a className={styles.headerContact} href={contact} target="_blank" rel="noopener noreferrer">
        {t.whatsapp} <span aria-hidden="true">↗</span>
      </a>}
    </div>
  </header>;
}
