import type { TripDeparture, TripOffer } from './contract.ts';

export const TRIP_CATALOGUE_VERSION = 'JLFA-TRIP-OFFER-03-v1' as const;
export const STANDARD_CATALOGUE_ID = 'standard-full-day-v1' as const;
export type TripCatalogueId = typeof STANDARD_CATALOGUE_ID | 'keys-v1';
export type TripSeason = 'midwinter' | 'pesach' | 'summer';
export type TripCatalogueSnapshot = {
  version: typeof TRIP_CATALOGUE_VERSION;
  id: TripCatalogueId;
  fishingMinutes: number;
  overallMinutes: number;
  baitIncluded?: boolean;
  rodUseIncluded?: boolean;
  transportIncluded?: boolean;
};
export const STANDARD_TRIP_TERMS = Object.freeze({
  version: TRIP_CATALOGUE_VERSION,
  id: STANDARD_CATALOGUE_ID,
  fishingMinutes: 360,
  overallMinutes: 480,
  baitIncluded: true,
  rodUseIncluded: true,
  transportIncluded: true,
} satisfies TripCatalogueSnapshot);
export const STANDARD_TRIP_PRICES = Object.freeze({ firstMinor: 15000, siblingMinor: 10000 });
export function hasTripVenue(record: { venue?: string | undefined }): boolean {
  return typeof record.venue === 'string' && record.venue.trim().length > 0;
}

/** Publication is explicit. The caller additionally checks its clock/readiness. */
export function isTripDeparturePublished(departure: TripDeparture): boolean {
  return departure.published === true && (departure.status === 'draft' || departure.status === 'confirmed');
}
type FormatRecord = Pick<TripDeparture, 'kind'> & {
  catalogueId?: TripCatalogueId | undefined;
  catalogue?: TripCatalogueSnapshot | undefined;
};
export function tripFormatLabel(record: FormatRecord, locale: 'en' | 'he'): string {
  if (record.catalogueId === STANDARD_CATALOGUE_ID || record.catalogue?.id === STANDARD_CATALOGUE_ID)
    return locale === 'he' ? 'טיול דיג ליום שלם' : 'Full-Day Fishing Trip';
  return record.kind === 'keys'
    ? locale === 'he'
      ? 'דיג בגשרי הקיז'
      : 'Keys Bridge fishing'
    : locale === 'he'
      ? 'טיול דיג מקומי'
      : 'Local fishing trip';
}
export function tripOfferLabel(offer: TripOffer, locale: 'en' | 'he'): string {
  return tripFormatLabel(offer.snapshot, locale);
}
export function tripSeasonLabel(season: TripSeason, locale: 'en' | 'he'): string {
  return {
    midwinter: ['Midwinter', 'חופשת חורף'],
    pesach: ['Pesach break', 'חופשת פסח'],
    summer: ['Summer weeks', 'שבועות קיץ'],
  }[season][locale === 'he' ? 1 : 0]!;
}

export function standardTripDescription(locale: 'en' | 'he'): string {
  return locale === 'he'
    ? 'כשש שעות דיג וכשמונה שעות מהאיסוף ועד החזרה. פיתיון, חכות לשימוש במהלך הטיול והסעה כלולים במחיר.'
    : 'About six hours of fishing and eight hours from pickup to return. Bait, rods for use during the trip and transportation are included.';
}
