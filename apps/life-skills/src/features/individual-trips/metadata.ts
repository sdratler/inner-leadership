import type { Metadata } from 'next';
import { academyPath, type AcademyRouteMode } from '../group-application/academy-routing.ts';

export type TripLandingLocale = 'en' | 'he';
export type ApprovedTripPhoto = { src: string; width: number; height: number; alt: string };
export type TripLandingMetadataInput = { locale: TripLandingLocale; publicUrl: string; photo: ApprovedTripPhoto; signupOpen?: boolean };
export const TRIP_LOCKED_LOGO = '/groups/brand/jlfa-logo-locked-v1.png';
// Plain-text social previews cannot use HTML bdi around the numeric range.
const hebrewTripAges = '\u20669–17\u2069';
export const TRIP_LANDING_COPY = {
  en: {
    title: 'Fishing trips for boys ages 9–17 | Jewish Leadership Fishing Academy',
    description: 'Full-Day Fishing Trips for boys ages 9–17 with Rabbi Shlomo: about six fishing hours and eight hours overall. Request preferred dates for free.',
    invitation: 'Join Rabbi Shlomo for a South Florida fishing trip for boys ages 9–17. See past trips and request a date for free.',
  },
  he: {
    title: `טיולי דיג לבנים בגילי ${hebrewTripAges} | האקדמיה לדיג ולמנהיגות יהודית`,
    description: `טיולי דיג ליום שלם עם הרב שלמה לבנים בגילי ${hebrewTripAges}: כשש שעות דיג וכשמונה שעות בסך הכול. בקשת תאריכים מועדפים ללא עלות.`,
    invitation: `הצטרפו לטיול דיג עם הרב שלמה בדרום פלורידה לבנים בגילי ${hebrewTripAges}. צפו בטיולים קודמים ובקשו תאריך ללא עלות.`,
  },
} as const;
const TRIP_CONTACT_COPY={
  en:{title:'Fishing trips with Rabbi Shlomo | Jewish Leadership Fishing Academy',description:'Explore South Florida fishing trips for boys ages 9–17 and ask Rabbi Shlomo about dates.',invitation:'See our past fishing trips and ask Rabbi Shlomo about dates for boys ages 9–17.'},
  he:{title:'טיולי דיג עם הרב שלמה | האקדמיה לדיג ולמנהיגות יהודית',description:`טיולי דיג בדרום פלורידה לבנים בגילי ${hebrewTripAges}. אפשר לפנות לרב שלמה ולברר על תאריכים.`,invitation:`צפו בטיולי דיג קודמים ופנו לרב שלמה לבירור תאריכים לבנים בגילי ${hebrewTripAges}.`},
} as const;
export function tripLandingCopy(locale:TripLandingLocale,signupOpen=false){return signupOpen?TRIP_LANDING_COPY[locale]:TRIP_CONTACT_COPY[locale];}
export const TRIP_SERVICE_ORIGIN = 'https://life-skills.bneineviimacademy.org';
export function tripPortalUrl(locale: TripLandingLocale) {
  return TRIP_SERVICE_ORIGIN + '/' + locale + '/trips';
}
export function tripParentLoginUrl(locale: TripLandingLocale) {
  return TRIP_SERVICE_ORIGIN + '/' + locale + '/login?next=' + encodeURIComponent('/' + locale + '/trips');
}
export function fishingHomeMetadata(locale: TripLandingLocale, mode: AcademyRouteMode) {
  const origin = mode === 'bna' ? 'https://bneineviimacademy.org' : TRIP_SERVICE_ORIGIN;
  const home = (language: TripLandingLocale) => origin + academyPath(language, '', mode);
  const {title, description} = TRIP_LANDING_COPY[locale];
  const logo = origin + TRIP_LOCKED_LOGO;
  return {
    title, description, alternates: {canonical: home(locale), languages: {en: home('en'), he: home('he')}},
    openGraph: {type: 'website', title, description, url: home(locale), locale: locale === 'he' ? 'he_IL' : 'en_US',
      images: [{url: logo, alt: locale === 'he' ? 'האקדמיה לדיג ולמנהיגות יהודית' : 'Jewish Leadership Fishing Academy'}]},
    twitter: {card: 'summary', title, description, images: [logo]},
    icons: {icon: [{url: logo, type: 'image/png'}], apple: [{url: logo, type: 'image/png'}]},
  } satisfies Metadata;
}
const hosts = new Set(['bneineviimacademy.org', 'life-skills.bneineviimacademy.org']);
const publicPage = /^(?:\/(?:he\/)?fishing-academy(?:\/trips)?|\/(?:en|he)\/florida(?:\/trips)?)\/?$/;
const publicPhoto = /^\/(?:groups\/(?:academy|people)|images|trips|individual-trips)\/[A-Za-z0-9_./-]+\.(?:jpe?g|png|webp)$/i;
function invalid(): never { throw new Error('TRIP_LANDING_METADATA_UNAVAILABLE'); }
function httpsUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\s\\?#%]/.test(raw) || /\/\.\.?\//.test(raw)) return invalid();
  let url: URL; try { url = new URL(raw); } catch { return invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || !hosts.has(url.hostname)) return invalid();
  return url;
}
/** Caller separately admits the exact approved bytes. URL validation cannot
 * certify photo identity, owner approval or anonymous download availability. */
export function tripLandingUrls(input: TripLandingMetadataInput) {
  if (!input || !['en', 'he'].includes(input.locale)) return invalid();
  const canonical = httpsUrl(input.publicUrl), image = httpsUrl(input.photo?.src);
  if (!publicPage.test(canonical.pathname) || image.origin !== canonical.origin || !publicPhoto.test(image.pathname) || /\/(?:api|auth|private|family|parent|client|workspace|app|operations|seminar)(?:\/|$)/i.test(image.pathname)) return invalid();
  if (![input.photo.width, input.photo.height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 12000) || typeof input.photo.alt !== 'string' || input.photo.alt.trim().length < 1 || input.photo.alt.length > 300 || /[\u0000-\u001f\u007f]/.test(input.photo.alt)) return invalid();
  const extension = image.pathname.split('.').at(-1)!.toLowerCase();
  const imageType = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg';
  return { publicUrl: canonical.href, imageUrl: image.href, imageType, logoUrl: new URL(TRIP_LOCKED_LOGO, canonical).href };
}
/** Current trips only: never replace the historical seminar metadata or use a
 * private parent/owner destination as a social preview. No amount is advertised. */
export function individualTripLandingMetadata(input: TripLandingMetadataInput): Metadata {
  const urls = tripLandingUrls(input), copy = tripLandingCopy(input.locale,input.signupOpen===true);
  return {
    title: copy.title, description: copy.description, alternates: { canonical: urls.publicUrl },
    openGraph: { type: 'website', title: copy.title, description: copy.description, url: urls.publicUrl,
      siteName: input.locale === 'he' ? 'האקדמיה לדיג ולמנהיגות יהודית' : 'Jewish Leadership Fishing Academy', locale: input.locale === 'he' ? 'he_IL' : 'en_US',
      images: [{ url: urls.imageUrl, type: urls.imageType, width: input.photo.width, height: input.photo.height, alt: input.photo.alt }],
    },
    twitter: { card: 'summary_large_image', title: copy.title, description: copy.description, images: [{ url: urls.imageUrl, alt: input.photo.alt }] },
    icons: { icon: [{ url: urls.logoUrl, type: 'image/png' }], apple: [{ url: urls.logoUrl }] },
  };
}
export const tripLandingMetadata = individualTripLandingMetadata;
