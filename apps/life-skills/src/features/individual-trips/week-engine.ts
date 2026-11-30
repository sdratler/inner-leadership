import { AppError } from '../../lib/errors.ts';
import { TRIP_TIME_ZONE, type TripDeparture, type TripState } from './contract.ts';
import { isTripDeparturePublished, hasTripVenue } from './catalogue.ts';
import type { TripWeek } from './week-contract.ts';

export function tripCalendarDate(value: string | Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TRIP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  return ['year', 'month', 'day'].map((kind) => parts.find((part) => part.type === kind)!.value).join('-');
}
function invalid(): never {
  throw new AppError('INVALID_REQUEST');
}
export function weekComponents(state: TripState, week: TripWeek, forOffer = false): TripDeparture[] {
  const start = Date.parse(week.startDate + 'T12:00:00Z');
  if (
    !Number.isFinite(start) ||
    new Date(start).toISOString().slice(0, 10) !== week.startDate ||
    ![4, 5].includes(week.componentCount) ||
    week.departureIds.length > week.componentCount ||
    new Set(week.departureIds).size !== week.departureIds.length
  )
    invalid();
  const components = week.departureIds.map((id) => state.departures.find((row) => row.id === id) ?? invalid());
  const dates = components.map((row) => tripCalendarDate(row.departureAt));
  if (
    new Set(dates).size !== dates.length ||
    dates.some(
      (date) => Date.parse(date + 'T12:00:00Z') < start || Date.parse(date + 'T12:00:00Z') >= start + 7 * 86400000,
    )
  )
    invalid();
  if (
    week.prices &&
    (week.prices.length !== week.componentCount ||
      new Set(week.prices.map((row) => row.departureId)).size !== week.prices.length ||
      week.prices.some(
        (row) =>
          !week.departureIds.includes(row.departureId) ||
          !Number.isSafeInteger(row.firstMinor) ||
          !Number.isSafeInteger(row.secondMinor) ||
          row.firstMinor <= 0 ||
          row.secondMinor <= 0,
      ))
  )
    invalid();
  if (
    (week.published || forOffer) &&
    (components.length !== week.componentCount ||
      components.some((row) => row.season !== 'summer' || !isTripDeparturePublished(row)))
  )
    invalid();
  if (
    forOffer &&
    (!week.published ||
      !week.prices ||
      !week.terms?.creditTermsAcknowledged ||
      week.terms.cancellationBasis !== 'actual_component_paid_value')
  )
    throw new AppError('CONFLICT');
  if (forOffer && components.some((component) => !hasTripVenue(component))) throw new AppError('CONFLICT');
  return components.sort((a, b) => Date.parse(a.departureAt) - Date.parse(b.departureAt));
}
export function isTripWeekPriced(state: TripState, week: TripWeek): boolean {
  try {
    weekComponents(state, week, true);
    return true;
  } catch {
    return false;
  }
}
