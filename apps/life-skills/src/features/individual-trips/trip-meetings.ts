import { tripCalendarDate } from './week-engine.ts';
import { TRIP_HUB_PREFERENCES } from './config.ts';
import { AppError } from '../../lib/errors.ts';
import {
  isCurrentTripChildEligible,
  type TripAvailability,
  type TripDeparture,
  type TripGroupSummary,
  type TripHousehold,
  type TripOffer,
  type TripMeeting,
  type TripOption,
  type TripState,
} from './contract.ts';

export function departureMeetings(item: TripDeparture): TripMeeting[] {
  const primary: TripMeeting = {
    id: item.pickupHub.id,
    label: item.pickupHub.label,
    mode: 'transport',
    meetAt: item.departureAt,
    collectAt: item.returnAt,
  };
  return [...(item.pickupHub.permissionConfirmed ? [primary] : []), ...(item.meetingOptions ?? [])];
}

export function validateDepartureMeetings(item: TripDeparture): void {
  const reserved = new Set([item.pickupHub.id]);
  for (const point of item.meetingOptions ?? []) {
    if (
      reserved.has(point.id) ||
      Date.parse(point.meetAt) < Date.parse(item.departureAt) ||
      Date.parse(point.meetAt) > Date.parse(item.fishingStartAt) ||
      Date.parse(point.collectAt) < Date.parse(item.fishingEndAt) ||
      Date.parse(point.collectAt) > Date.parse(item.returnAt)
    )
      throw new AppError('INVALID_REQUEST');
    reserved.add(point.id);
  }
}

/** Legacy offers always occupy a vehicle seat. Only the meeting frozen on a new offer can release it. */
export function transportAndActivityCapacity(state: TripState, item: TripDeparture, nonpaying: number) {
  const cap = Math.min(item.desiredChildLimit, item.activityChildLimit);
  const transportChildCapacity = item.transport.verified
    ? Math.max(0, item.transport.totalSeats - item.transport.driverAdults - item.transport.otherAdults)
    : 0;
  const supportsDropoff = item.meetingOptions?.some((m) => m.mode === 'dropoff') ?? false;
  const active = state.offers.filter((o) => o.departureId === item.id);
  let occupiedPayingChildren = 0,
    riders = 0;
  for (const offer of active) {
    const children = offer.children.filter((child) => child.status !== 'cancelled').length;
    occupiedPayingChildren += children;
    if (offer.snapshot.meeting?.mode !== 'dropoff') riders += children;
  }
  const remainingActivityPlaces = Math.max(0, cap - nonpaying - occupiedPayingChildren);
  const remainingTransportPlaces = Math.max(0, transportChildCapacity - nonpaying - riders);
  // A drop-off child releases only that child's vehicle seat. Everyone already
  // riding, including nonpaying children, must still fit the verified vehicle.
  const existingRidersFit =
    item.transport.verified &&
    item.transport.driverAdults >= 1 &&
    item.transport.driverAdults + item.transport.otherAdults + nonpaying + riders <= item.transport.totalSeats;
  const maximumChildren = supportsDropoff && existingRidersFit ? cap : Math.min(cap, transportChildCapacity);
  const maximumPayingChildren = Math.max(0, maximumChildren - nonpaying);
  const availablePayingChildren = !existingRidersFit
    ? 0
    : supportsDropoff
      ? remainingActivityPlaces
      : Math.min(remainingActivityPlaces, remainingTransportPlaces);
  return {
    existingRidersFit,
    transportChildCapacity,
    maximumChildren,
    maximumPayingChildren,
    occupiedPayingChildren,
    availablePayingChildren,
    remainingActivityPlaces,
    remainingTransportPlaces,
  };
}

function pickupAreaKey(value: string): string {
  const normalized = value.trim().normalize('NFKC').toLowerCase();
  const hub = TRIP_HUB_PREFERENCES.find(
    (row) => row.id === normalized || row.label.toLowerCase() === normalized || row.heLabel === normalized,
  );
  return hub?.id ?? normalized;
}

function matchesPickup(option: TripOption, item: TripDeparture): boolean {
  if (
    option.meetingChoices?.some(
      (choice) => choice.departureId === item.id && departureMeetings(item).some((m) => m.id === choice.meetingId),
    )
  )
    return true;
  const looseAreas = option.pickupAreas.map(pickupAreaKey);
  if (!looseAreas.length) return !option.onlySelectedMeetings;
  return departureMeetings(item).some(
    (point) => looseAreas.includes(pickupAreaKey(point.id)) || looseAreas.includes(pickupAreaKey(point.label)),
  );
}

type DemandRequest = Pick<TripAvailability, 'id' | 'childId' | 'selection' | 'status'> & {
  weekId?: string;
  options: (TripOption & { departureId?: string })[];
};

/** Weekly interest covers the exact dates the parent saw. Never substitute
 * changed components from a later catalogue revision. No booking is created. */
export function familyDemandRequests(state: TripState, family: TripHousehold): DemandRequest[] {
  const result: DemandRequest[] = [...family.availability];
  for (const interest of family.weekInterests ?? []) {
    if (interest.status !== 'interested') continue;
    let days = interest.components;
    if (!days) {
      const week = state.weeks?.find((row) => row.id === interest.weekId && row.revision === interest.weekRevision);
      if (!week) continue;
      days = week.departureIds.flatMap((id) => {
        const item = state.departures.find((row) => row.id === id);
        if (!item) return [];
        const date = tripCalendarDate(item.departureAt);
        return interest.dates.includes(date) ? [{ departureId: id, date, kind: item.kind }] : [];
      });
    }
    const options = days.map((day) => ({ ...day, pickupAreas: [] }));
    for (const childId of interest.childIds)
      result.push({
        id: interest.id,
        weekId: interest.weekId,
        childId,
        selection: 'all',
        status: interest.status,
        options,
      });
  }
  return result;
}

export function acceptedDemandOffers(state: TripState, familyId: string, request: DemandRequest): TripOffer[] {
  return state.offers.filter(
    (offer) =>
      offer.householdId === familyId &&
      offer.acceptedAt &&
      offer.children.some(
        (child) =>
          child.childId === request.childId &&
          child.status !== 'cancelled' &&
          (child.requestGroupIds.includes(request.id) ||
            (request.weekId !== undefined &&
              request.options.some((option) => option.departureId === offer.departureId))),
      ),
  );
}

/** The caller supplies only active verified Fishing households when counting interest. Held seats always consume actual inventory. */
export function interestedInDeparture(
  state: TripState,
  item: TripDeparture,
  date: string,
  verified: ReadonlySet<string>,
): number {
  const children = new Set<string>();
  for (const family of state.households) {
    if (!verified.has(family.ownerAccountId + ':' + family.id)) continue;
    for (const request of familyDemandRequests(state, family)) {
      if (request.status !== 'interested' || children.has(request.childId)) continue;
      const child = family.children.find((c) => c.id === request.childId);
      if (!child || !isCurrentTripChildEligible(child) || child.mediaUse !== (item.mediaGroup === 'yes')) continue;
      const option = request.options.find(
        (o) => o.date === date && o.kind === item.kind && (!o.departureId || o.departureId === item.id),
      );
      if (!option || !matchesPickup(option, item)) continue;
      if (hasCommittedChoice(state, family, request, item)) continue;
      children.add(child.id);
    }
  }
  return children.size;
}

function hasCommittedChoice(
  state: TripState,
  family: TripHousehold,
  request: DemandRequest,
  item: TripDeparture,
): boolean {
  return state.offers.some(
    (o) =>
      o.householdId === family.id &&
      o.acceptedAt &&
      o.children.some(
        (c) =>
          c.childId === request.childId &&
          c.status !== 'cancelled' &&
          ((request.selection === 'any' && c.requestGroupIds.includes(request.id)) ||
            (Date.parse(o.snapshot.departureAt) < Date.parse(item.returnAt) &&
              Date.parse(item.departureAt) < Date.parse(o.snapshot.returnAt))),
      ),
  );
}

export function chooseDepartureMeeting(
  state: TripState,
  family: TripHousehold,
  requestId: string,
  summary: TripGroupSummary,
  meetingId: string,
  mode: 'add' | 'replace',
  now: string,
) {
  const request = family.availability.find((row) => row.id === requestId && row.status === 'interested');
  const child = family.children.find((c) => c.id === request?.childId);
  const item = state.departures.find((d) => d.id === summary.departureId);
  const point = summary.meetings.find((m) => m.id === meetingId);
  const option = request?.options.find((o) => o.date === summary.date && o.kind === summary.kind);
  if (!request || !child || !item || !option || !point) throw new AppError('NOT_FOUND');
  if (!summary.capacityVerified) throw new AppError('CONFLICT');
  if (
    !isCurrentTripChildEligible(child) ||
    child.mediaUse !== (item.mediaGroup === 'yes') ||
    hasCommittedChoice(state, family, request, item) ||
    summary.remainingPlaces < 1 ||
    (point.mode === 'transport' && summary.remainingTransportPlaces < 1)
  )
    throw new AppError('CONFLICT');
  const choices = mode === 'add' ? [...(option.meetingChoices ?? [])] : [];
  if (!choices.some((c) => c.departureId === item.id && c.meetingId === point.id))
    choices.push({ departureId: item.id, meetingId: point.id });
  if (choices.length > 8) throw new AppError('INVALID_REQUEST');
  request.history.push({
    selection: request.selection,
    options: structuredClone(request.options),
    note: request.note,
    status: request.status,
    replacedAt: now,
  });
  option.meetingChoices = choices;
  if (mode === 'replace') {
    option.pickupAreas = [];
    option.onlySelectedMeetings = true;
  }
}
