import {
  TRIP_TIME_ZONE,
  type TripGroupSummary,
  type TripHousehold,
  type TripKind,
  type TripOffer,
  type TripState,
} from './contract.ts';
import { bundleOffers, paymentAnchor } from './week-payment.ts';
import { dueMinor } from './engine.ts';

/** Read-only client projection of the server-owned public group summary.
 * Never derive a group census from the partial household TripState. */
export type ParentGroupSummary = TripGroupSummary;
export type ParentCalendarState = TripState & { groupSummaries?: ParentGroupSummary[] };
export type ParentStatus =
  | 'requested'
  | 'offered'
  | 'due'
  | 'paid_forming'
  | 'confirmed'
  | 'available'
  | 'waitlisted'
  | 'expired'
  | 'withdrawn'
  | 'cancelled'
  | 'review'
  | 'cancellation_pending'
  | 'alternative_chosen'
  | 'completed';
export type ParentCalendarItem = {
  id: string;
  date: string;
  kind: TripKind;
  title: string;
  childIds: string[];
  marks: { childId?: string; status: ParentStatus }[];
  pickupAreas: string[];
  offerId?: string;
  requestId?: string;
  departureId?: string;
  group?: ParentGroupSummary;
  season?: 'midwinter' | 'pesach' | 'summer';
};
export function newYorkDate(value: Date | string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TRIP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  return ['year', 'month', 'day'].map((type) => parts.find((p) => p.type === type)!.value).join('-');
}
export function validParentDate(value: string | null): value is string {
  if (!value || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function changeDay(date: string, days: number): string {
  const next = new Date(date + 'T12:00:00Z');
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}
export function changeMonth(month: string, amount: number): string {
  const next = new Date(month + '-01T12:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + amount);
  return next.toISOString().slice(0, 7);
}
export function monthDays(month: string): string[] {
  const start = month + '-01',
    weekday = new Date(start + 'T12:00:00Z').getUTCDay();
  const next = new Date(changeMonth(month, 1) + '-01T12:00:00Z');
  next.setUTCDate(0);
  const count = Math.ceil((weekday + next.getUTCDate()) / 7) * 7;
  return Array.from({ length: count }, (_, i) => changeDay(start, i - weekday));
}
export function childAllocated(state: TripState, offerId: string, childId: string): number {
  return state.allocations
    .filter((a) => a.offerId === offerId && a.childId === childId)
    .reduce((sum, a) => sum + a.amountMinor, 0);
}
export function offerRemaining(state: TripState, offer: TripOffer): number {
  return offer.children
    .filter((c) => c.status !== 'cancelled')
    .reduce((sum, c) => sum + Math.max(0, c.amountMinor - childAllocated(state, offer.id, c.childId)), 0);
}
export function parentOfferAcceptable(offer: TripOffer, now: Date): boolean {
  return Boolean(
    !offer.weekBundleId &&
      offer.deliveryState === 'sent' &&
      !offer.acceptedAt &&
      offer.status === 'offered' &&
      !offer.paymentUnknown &&
      !offer.expirationRequestedAt &&
      offer.paymentDeadline &&
      Date.parse(offer.paymentDeadline) > now.getTime() &&
      offer.children.some((child) => child.status !== 'cancelled'),
  );
}
function paymentScope(state: TripState, offer: TripOffer) {
  const components = bundleOffers(state, offer),
    anchor = paymentAnchor(state, offer);
  return { components, anchor };
}
export function parentOfferPayable(state: TripState, offer: TripOffer, now: Date): boolean {
  const { components, anchor } = paymentScope(state, offer);
  if (
    anchor.id !== offer.id ||
    anchor.invoice?.status === 'uncollectible' ||
    anchor.invoice?.status === 'unknown' ||
    (anchor.invoice?.status === 'open' &&
      dueMinor(state, anchor) !== (anchor.invoice.verifiedRemainingMinor ?? anchor.invoice.amountMinor))
  )
    return false;
  return Boolean(
    anchor.paymentDeadline &&
      Date.parse(anchor.paymentDeadline) > now.getTime() &&
      components.every(
        (component) =>
          component.acceptedAt &&
          component.deliveryState === 'sent' &&
          !component.expirationRequestedAt &&
          !component.paymentUnknown &&
          component.invoice?.status !== 'unknown' &&
          ['accepted', 'partially_paid', 'confirmed'].includes(component.status) &&
          !component.children.some((child) => child.status !== 'cancelled' && child.cancellationReceivedAt),
      ),
  );
}
export function childCalendarStatus(
  state: TripState,
  offer: TripOffer,
  child: TripOffer['children'][number],
  now: Date,
): ParentStatus {
  if (child.status === 'cancelled') return 'cancelled';
  if (child.cancellationReceivedAt) return 'cancellation_pending';
  const { components, anchor } = paymentScope(state, offer);
  if (
    child.status === 'reconciliation_required' ||
    components.some(
      (component) =>
        component.paymentUnknown ||
        component.invoice?.status === 'unknown' ||
        component.invoice?.status === 'uncollectible' ||
        component.status === 'reconciliation_required',
    )
  )
    return 'review';
  const departure = state.departures.find((d) => d.id === offer.departureId);
  if (child.status === 'confirmed')
    return departure?.status === 'confirmed'
      ? 'confirmed'
      : departure?.status === 'completed'
        ? 'completed'
        : departure?.status === 'cancelled'
          ? 'review'
          : 'paid_forming';
  if (
    components.some((component) =>
      component.children.some((row) => row.status !== 'cancelled' && row.cancellationReceivedAt),
    )
  )
    return 'review';
  if (
    anchor.invoice?.status === 'open' &&
    dueMinor(state, anchor) !== (anchor.invoice.verifiedRemainingMinor ?? anchor.invoice.amountMinor)
  )
    return 'review';
  if (offer.status === 'cancelled') return 'cancelled';
  const expired =
    components.some((component) => component.status === 'expired' || Boolean(component.expirationRequestedAt)) ||
    (anchor.paymentDeadline !== null && Date.parse(anchor.paymentDeadline) <= now.getTime());
  if (expired) return childAllocated(state, offer.id, child.childId) > 0 ? 'review' : 'expired';
  if (offer.deliveryState === 'sent') return offer.acceptedAt ? 'due' : 'offered';
  return 'review';
}
export function parentCalendarItems(
  state: ParentCalendarState,
  family: TripHousehold,
  now: Date,
): ParentCalendarItem[] {
  const ownOffers = state.offers.filter((o) => o.householdId === family.id),
    groups = state.groupSummaries ?? [],
    items: ParentCalendarItem[] = [];
  for (const offer of ownOffers) {
    const group = groups.find((g) => g.departureId === offer.departureId);
    items.push({
      id: 'offer:' + offer.id,
      date: offer.snapshot.date,
      kind: offer.snapshot.kind,
      title: state.departures.find((d) => d.id === offer.departureId)?.title ?? offer.snapshot.pickupHubLabel,
      childIds: offer.children.map((c) => c.childId),
      marks: offer.children.map((c) => ({ childId: c.childId, status: childCalendarStatus(state, offer, c, now) })),
      pickupAreas: [offer.snapshot.pickupHubLabel],
      offerId: offer.id,
      departureId: offer.departureId,
      ...(group ? { group, ...(group.season ? { season: group.season } : {}) } : {}),
    });
  }
  for (const request of family.availability)
    for (const option of request.options) {
      const bound = ownOffers.filter((o) =>
        o.children.some(
          (c) => c.childId === request.childId && c.requestGroupIds.includes(request.id) && c.status !== 'cancelled',
        ),
      );
      if (bound.some((o) => o.snapshot.date === option.date && o.snapshot.kind === option.kind)) continue;
      const alternative = request.selection === 'any' && bound.some((o) => Boolean(o.acceptedAt));
      const group = groups.find((g) => g.date === option.date && g.kind === option.kind);
      items.push({
        id: `request:${request.id}:${option.date}:${option.kind}`,
        date: option.date,
        kind: option.kind,
        title: option.kind === 'keys' ? 'keys' : 'local',
        childIds: [request.childId],
        marks: [
          {
            childId: request.childId,
            status: request.status === 'withdrawn' ? 'withdrawn' : alternative ? 'alternative_chosen' : 'requested',
          },
        ],
        pickupAreas: option.pickupAreas,
        requestId: request.id,
        ...(group?.season ? { season: group.season } : {}),
      });
    }
  for (const interest of family.weekInterests ?? [])
    for (const date of interest.dates) {
      const covered = new Set(
        state.weekBundles
          ?.filter((bundle) => bundle.weekId === interest.weekId && bundle.householdId === family.id)
          .flatMap((bundle) =>
            bundle.components
              .filter((component) => component.date === date)
              .flatMap(
                (component) =>
                  ownOffers
                    .find((offer) => offer.id === component.offerId)
                    ?.children.filter((child) => child.status !== 'cancelled')
                    .map((child) => child.childId) ?? [],
              ),
          ),
      );
      const childIds = interest.childIds.filter((id) => !covered.has(id));
      if (!childIds.length) continue;
      items.push({
        id: `week-request:${interest.id}:${date}`,
        date,
        kind: 'local',
        title: interest.title,
        childIds,
        marks: childIds.map((childId) => ({
          childId,
          status: interest.status === 'withdrawn' ? 'withdrawn' : 'requested',
        })),
        pickupAreas: [],
        season: 'summer',
      });
    }
  for (const group of groups) {
    if (ownOffers.some((o) => o.departureId === group.departureId && o.children.some((c) => c.status !== 'cancelled')))
      continue;
    items.push({
      id: 'group:' + group.departureId,
      date: group.date,
      kind: group.kind,
      title: group.title,
      childIds: [],
      marks: [
        {
          status: group.status === 'cancelled' ? 'cancelled' : group.status === 'completed' ? 'completed' : 'available',
        },
      ],
      pickupAreas: group.meetings.map((m) => m.label),
      departureId: group.departureId,
      group,
      ...(group.season ? { season: group.season } : {}),
    });
  }
  for (const waiting of state.waitlist.filter((w) => w.householdId === family.id && w.status === 'waiting')) {
    const group = groups.find((g) => g.departureId === waiting.departureId),
      departure = state.departures.find((d) => d.id === waiting.departureId);
    if (!group && !departure) continue;
    items.push({
      id: 'waitlist:' + waiting.id,
      date: group?.date ?? newYorkDate(departure!.departureAt),
      kind: group?.kind ?? departure!.kind,
      title: group?.title ?? departure!.title,
      childIds: [waiting.childId],
      marks: [{ childId: waiting.childId, status: 'waitlisted' }],
      pickupAreas: group?.meetings.map((m) => m.label) ?? [departure!.pickupHub.label],
      departureId: waiting.departureId,
      ...(group ? { group, ...(group.season ? { season: group.season } : {}) } : {}),
    });
  }
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
export function parentMoneySummary(state: TripState, familyId: string, now: Date) {
  const offers = state.offers.filter((o) => o.householdId === familyId),
    receipts = state.receipts.filter((r) => r.householdId === familyId);
  const payable = offers.filter((o) => parentOfferPayable(state, o, now));
  const review = offers
    .filter((o) => paymentAnchor(state, o).id === o.id && o.acceptedAt && !parentOfferPayable(state, o, now))
    .reduce((sum, o) => sum + dueMinor(state, o), 0);
  return {
    review,
    due: payable.reduce((sum, o) => sum + dueMinor(state, o), 0),
    credit: state.creditLedger.filter((c) => c.householdId === familyId).reduce((sum, c) => sum + c.amountMinor, 0),
    received: receipts.reduce((sum, r) => sum + r.amountMinor, 0),
    unapplied: receipts.reduce((sum, r) => sum + r.unappliedMinor, 0),
  };
}
