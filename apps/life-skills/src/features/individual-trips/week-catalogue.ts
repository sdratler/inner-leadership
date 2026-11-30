import type { TripCatalogueId, TripSeason } from './catalogue.ts';
import { isCurrentTripChildEligible, type TripHousehold, type TripKind, type TripState } from './contract.ts';
import type { TripWeekTerms } from './week-contract.ts';
import { weekComponents, isTripWeekPriced, tripCalendarDate } from './week-engine.ts';
import { departureCapacity } from './engine.ts';
import { hasTripVenue } from './catalogue.ts';

export interface PublishedTripWeek {
  id: string;
  revision: number;
  title: string;
  startDate: string;
  componentCount: 4 | 5;
  configured: boolean;
  available: boolean;
  remainingPayingPlaces: number | null;
  totalFirstMinor: number | null;
  totalSecondMinor: number | null;
  terms: TripWeekTerms | null;
  eligibleChildIds?: string[];
  components: {
    departureId: string;
    date: string;
    kind: TripKind;
    catalogueId?: TripCatalogueId;
    season?: TripSeason;
    venue?: string;
    pickupHubId: string;
    pickupHubLabel: string;
    departureAt: string;
    returnAt: string;
    fishingStartAt: string;
    fishingEndAt: string;
    firstMinor: number | null;
    secondMinor: number | null;
    remainingPayingPlaces: number | null;
  }[];
}
/** Full native state only. Output contains no family, contact, roster or vehicle. */
export function publishedTripWeeks(state: TripState, now: Date, family?: TripHousehold): PublishedTripWeek[] {
  const result: PublishedTripWeek[] = [];
  for (const week of state.weeks ?? []) {
    if (!week.published) continue;
    try {
      const departures = weekComponents(state, week);
      if (
        departures.length !== week.componentCount ||
        departures.some((departure) => Date.parse(departure.departureAt) <= now.getTime())
      )
        continue;
      const eligibleChildIds = family?.children
        .filter(
          (child) =>
            isCurrentTripChildEligible(child) &&
            departures.every((departure) => child.mediaUse === (departure.mediaGroup === 'yes')),
        )
        .map((child) => child.id);
      if (family && !eligibleChildIds?.length) continue;
      const configured = isTripWeekPriced(state, week);
      const components = departures.map((departure) => {
        const price = week.prices?.find((row) => row.departureId === departure.id),
          capacity = departureCapacity(state, departure);
        const ready =
          hasTripVenue(departure) &&
          departure.operationalReady &&
          departure.pickupHub.permissionConfirmed &&
          departure.transport.verified &&
          capacity.minimumFeasible;
        return {
          departureId: departure.id,
          date: tripCalendarDate(departure.departureAt),
          kind: departure.kind,
          ...(departure.catalogueId ? { catalogueId: departure.catalogueId } : {}),
          ...(departure.season ? { season: departure.season } : {}),
          ...(departure.venue ? { venue: departure.venue } : {}),
          pickupHubId: departure.pickupHub.id,
          pickupHubLabel: departure.pickupHub.label,
          departureAt: departure.departureAt,
          returnAt: departure.returnAt,
          fishingStartAt: departure.fishingStartAt,
          fishingEndAt: departure.fishingEndAt,
          firstMinor: price?.firstMinor ?? null,
          secondMinor: price?.secondMinor ?? null,
          remainingPayingPlaces: ready ? capacity.availablePayingChildren : null,
        };
      });
      const allReady = components.every((row) => row.remainingPayingPlaces !== null),
        remainingPayingPlaces = allReady ? Math.min(...components.map((row) => row.remainingPayingPlaces!)) : null;
      result.push({
        id: week.id,
        revision: week.revision,
        title: week.title,
        startDate: week.startDate,
        componentCount: week.componentCount,
        configured,
        ...(eligibleChildIds ? { eligibleChildIds } : {}),
        available: configured && remainingPayingPlaces !== null && remainingPayingPlaces > 0,
        remainingPayingPlaces,
        totalFirstMinor: configured ? components.reduce((sum, row) => sum + row.firstMinor!, 0) : null,
        totalSecondMinor: configured ? components.reduce((sum, row) => sum + row.secondMinor!, 0) : null,
        terms: week.terms ? structuredClone(week.terms) : null,
        components,
      });
    } catch {
      /* A stale/incomplete owner configuration is not a bookable week. */
    }
  }
  return result.sort((a, b) => a.startDate.localeCompare(b.startDate));
}
