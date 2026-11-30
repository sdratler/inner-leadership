import { AppError } from '../../lib/errors.ts';
import { TRIP_TIME_ZONE, TRIP_VERSION, tripCommandSchema, parentTripCommandTypes, ownerTripCommandTypes, internalTripCommandTypes, isCurrentTripChildEligible, normalizeTripPhone, currentTripWhatsAppConsent, TRIP_WHATSAPP_CONSENT_VERSION } from './contract.ts';
import type { TripActor, TripAllocation, TripCommand, TripCommandContext, TripDeparture, TripHousehold, TripOffer, TripQuoteChild, TripReply, TripState } from './contract.ts';
import { STANDARD_CATALOGUE_ID, STANDARD_TRIP_PRICES, STANDARD_TRIP_TERMS, TRIP_CATALOGUE_VERSION, isTripDeparturePublished, hasTripVenue } from './catalogue.ts';
import { TRIP_WEEK_VERSION, type TripWeek, type TripWeekBundle } from './week-contract.ts';
import { publishedTripWeeks } from './week-catalogue.ts';
import { weekComponents } from './week-engine.ts';
import { bundleOffers, paymentAnchor, paymentOffers } from './week-payment.ts';
import type { TripGroupSummary } from './contract.ts';
import { acceptedDemandOffers, familyDemandRequests, chooseDepartureMeeting, departureMeetings, interestedInDeparture, transportAndActivityCapacity, validateDepartureMeetings } from './trip-meetings.ts';
export type { TripState, TripActor, TripCommand } from './contract.ts';

export function initialTripState(): TripState {
  return { version: TRIP_VERSION, revision: 0, priceVersion: 1, prices: { local: { firstMinor: 15000, siblingMinor: 10000 }, keys: { firstMinor: 30000, siblingMinor: 25000 } }, households: [], departures: [], offers: [], receipts: [], allocations: [], creditLedger: [],waitlist:[], weeks: [], weekBundles: [] };
}
const fail = (code: 'INVALID_REQUEST' | 'NOT_FOUND' | 'CONFLICT' | 'FORBIDDEN' = 'CONFLICT'): never => { throw new AppError(code); };
const ensure = (condition: unknown, code: 'INVALID_REQUEST' | 'NOT_FOUND' | 'CONFLICT' | 'FORBIDDEN' = 'CONFLICT'): void => { if (!condition) fail(code); };
const ms = (value: string) => new Date(value).getTime();
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const activeChild = (child: TripQuoteChild) => child.status !== 'cancelled';
const overlaps = (a: { departureAt: string; returnAt: string }, b: { departureAt: string; returnAt: string }) => ms(a.departureAt) < ms(b.returnAt) && ms(b.departureAt) < ms(a.returnAt);
function nyDate(value: string | Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TRIP_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value));
  return ['year', 'month', 'day'].map(kind => parts.find(part => part.type === kind)!.value).join('-');
}
function validDate(date: string): boolean { const parsed = new Date(`${date}T12:00:00Z`); return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date; }
function sunday(date: string): boolean { return validDate(date) && new Date(`${date}T12:00:00Z`).getUTCDay() === 0; }
function household(state: TripState, id: string): TripHousehold { return state.households.find(row => row.id === id) ?? fail('NOT_FOUND'); }
function departure(state: TripState, id: string): TripDeparture { return state.departures.find(row => row.id === id) ?? fail('NOT_FOUND'); }
function ownHousehold(state: TripState, actor: TripActor): TripHousehold {
  const row = state.households.find(item => item.id === actor.householdId && item.ownerAccountId === actor.accountId);
  return row ?? fail('NOT_FOUND');
}
function offerFor(state: TripState, actor: TripActor, id: string): TripOffer {
  const offer = state.offers.find(row => row.id === id);
  if (!offer || actor.role === 'parent' && offer.householdId !== ownHousehold(state, actor).id) fail('NOT_FOUND');
  return offer!;
}
function offerAllocations(state: TripState, offer: TripOffer, child?: TripQuoteChild): TripAllocation[] { return state.allocations.filter(row => row.offerId === offer.id && (!child || row.childId === child.childId)); }
function paidMinor(state: TripState, offer: TripOffer, child?: TripQuoteChild): number { return sum(offerAllocations(state, offer, child).map(row => row.amountMinor)); }
export function dueMinor(state: TripState, offer: TripOffer): number { return sum(paymentOffers(state, offer).flatMap(component => component.children.filter(activeChild).map(child => Math.max(0, child.amountMinor - paidMinor(state, component, child))))); }
export function householdCreditMinor(state: TripState, householdId: string): number { return sum(state.creditLedger.filter(row => row.householdId === householdId).map(row => row.amountMinor)); }
function nonpayingIds(item: TripDeparture): string[] { return [...(item.sonAttending ? ['organizer-son'] : []), ...item.otherNonpayingChildren.map(row => row.id)]; }

export function departureCapacity(state: TripState, itemOrId: TripDeparture | string) {
  const item = typeof itemOrId === 'string' ? departure(state, itemOrId) : itemOrId;
  const nonpayingChildren = nonpayingIds(item).length;
  const capacity = transportAndActivityCapacity(state, item, nonpayingChildren);
  const relevant = state.offers.filter(row => row.departureId === item.id);
  const paidChildren = sum(relevant.map(row => row.children.filter(child => child.status === 'confirmed' && !child.cancellationReceivedAt && paidMinor(state, row, child) >= child.amountMinor && row.acceptedAt !== null).length));
  return { ...capacity, desiredChildLimit: item.desiredChildLimit, activityChildLimit: item.activityChildLimit, nonpayingChildren, heldPayingChildren: capacity.occupiedPayingChildren - paidChildren, paidChildren, minimumPaid: item.minimumPaid, minimumFeasible: capacity.existingRidersFit && item.minimumPaid <= capacity.maximumPayingChildren };
}

function availableToFamily(item: TripDeparture, family: TripHousehold, now: Date): boolean {
  return isTripDeparturePublished(item) && ms(item.departureAt) > now.getTime() &&
    family.children.some(child => isCurrentTripChildEligible(child) && child.mediaUse === (item.mediaGroup === 'yes'));
}

function groupSummary(state: TripState, item: TripDeparture, eligibleParents: ReadonlySet<string>): TripGroupSummary {
  const c = departureCapacity(state,item), date = nyDate(item.departureAt);
  const capacityVerified = item.operationalReady && hasTripVenue(item) && item.transport.verified && item.pickupHub.permissionConfirmed && c.minimumFeasible;
  const progress = capacityVerified ? {capacityVerified:true as const,paidPlaces:c.paidChildren,minimumPaid:item.minimumPaid,placesNeeded:Math.max(0,item.minimumPaid-c.paidChildren),
    remainingActivityPlaces:c.remainingActivityPlaces,remainingTransportPlaces:c.remainingTransportPlaces,remainingPlaces:c.availablePayingChildren}
    : {capacityVerified:false as const,paidPlaces:null,minimumPaid:null,placesNeeded:null,remainingActivityPlaces:null,remainingTransportPlaces:null,remainingPlaces:null};
  return {departureId:item.id, date, kind:item.kind, title:item.title, status:item.status, departureAt:item.departureAt, returnAt:item.returnAt,
    fishingStartAt:item.fishingStartAt, fishingEndAt:item.fishingEndAt, interestedChildren:interestedInDeparture(state,item,date,eligibleParents),
    ...progress,
    offerable:capacityVerified,
    season:item.season, catalogueId:item.catalogueId, ...(item.venue ? {venue:item.venue} : {}), meetings:departureMeetings(item)};
}

/** Demand counts unique child identities; an any-of group never becomes N boys. */
export function tripDemand(state: TripState) {
  const unique = new Set<string>(), byOption = new Map<string, { date: string; kind: 'local' | 'keys'; childIds: Set<string>; allChildIds: Set<string>; anyChildIds: Set<string> }>();
  for (const family of state.households) for (const request of familyDemandRequests(state,family).filter(row => row.status === 'interested')) {
    const accepted = acceptedDemandOffers(state,family.id,request);
    if (request.selection === 'any' && accepted.length) continue;
    const options = request.options.filter(option => !accepted.some(offer => offer.snapshot.date === option.date && offer.snapshot.kind === option.kind));
    if (options.length) unique.add(request.childId);
    for (const option of options) {
      const key = `${option.date}:${option.kind}`, row = byOption.get(key) ?? { date: option.date, kind: option.kind, childIds: new Set<string>(), allChildIds: new Set<string>(), anyChildIds: new Set<string>() };
      row.childIds.add(request.childId); (request.selection === 'all' ? row.allChildIds : row.anyChildIds).add(request.childId); byOption.set(key, row);
    }
  }
  return { uniqueChildren: unique.size, byDate: [...byOption.values()].map(row => ({ date: row.date, kind: row.kind, children: row.childIds.size, allChildren: row.allChildIds.size, anyChildren: row.anyChildIds.size })).sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind)) };
}

/** A projection is not authorization; native store rechecks live membership first. */
export function projectTripState(state: TripState, actor: TripActor, now = new Date(), eligibleParents: ReadonlySet<string> = new Set()): TripState {
  const result = structuredClone(state);
  for (const offer of result.offers) {
    if (actor.role === 'parent' && offer.invoice?.status === 'open' &&
      dueMinor(result,offer) !== (offer.invoice.verifiedRemainingMinor ?? offer.invoice.amountMinor)) offer.invoice.url = '';
    if (offer.cardOrder) {
      delete offer.cardOrder.selection;
      if (actor.role !== 'owner') {
        delete offer.cardOrder.providerCustomerId;
        delete offer.cardOrder.providerInvoiceId;
      }
    }
  }
  if (actor.role === 'owner') return result;
  const family = ownHousehold(result, actor), childIds = new Set(family.children.map(row => row.id));
  result.groupSummaries = state.departures.filter(item => availableToFamily(item,family,now)).map(item => groupSummary(state,item,eligibleParents));
  result.revision = family.revision;
  result.households = [family]; result.offers = result.offers.filter(row => row.householdId === family.id).map(row => ({ ...row, ownerNote: '', exceptions: [] }));
  const departures = new Set(result.offers.map(row => row.departureId));
  result.departures = result.departures.filter(row => departures.has(row.id)).map(row => ({ ...row, attendance: row.attendance.filter(item => childIds.has(item.childId)), ownerResourceId: '', transport: { ...row.transport, vehicleId: '' }, otherNonpayingChildren: [] }));
  result.receipts = result.receipts.filter(row => row.householdId === family.id).map(row=>({...row,...(row.creditResolutions?{creditResolutions:row.creditResolutions.map(resolution=>({...resolution,note:'',ownerAccountId:''}))}:{})})); result.allocations = result.allocations.filter(row => row.householdId === family.id); result.creditLedger = result.creditLedger.filter(row => row.householdId === family.id);
  result.waitlist=result.waitlist.filter(row=>row.householdId===family.id).map(row=>({...row,note:''}));
  result.weekBundles = (result.weekBundles ?? []).filter(row => row.householdId === family.id);
  // Keep owner configuration private; publish only the eligible-family DTO.
  result.publishedWeeks = publishedTripWeeks(state,now,family);
  delete result.weeks;
  return result;
}

function assertSundaySchedule(state: TripState, item: TripDeparture): void {
  const date = nyDate(item.departureAt);
  if (!sunday(date)) return;
  const active = (row: TripDeparture) => row.status !== 'cancelled' && (row.operationalReady || row.published === true || row.status === 'confirmed' || state.offers.some(offer => offer.departureId === row.id && offer.children.some(activeChild)));
  if (active(item)) ensure(!state.departures.some(other => other.id !== item.id && nyDate(other.departureAt) === date && active(other)));
}
function assertCatalogueTiming(item: TripDeparture): void {
  if (item.kind === 'local') {
    ensure(item.catalogueId === STANDARD_CATALOGUE_ID, 'INVALID_REQUEST');
    // The catalogue stores approximate program targets. Actual ordered times
    // remain the owner's explicit quote; no invented duration tolerance/gate.
    ensure(ms(item.departureAt) <= ms(item.fishingStartAt) && ms(item.fishingStartAt) < ms(item.fishingEndAt) && ms(item.fishingEndAt) <= ms(item.returnAt), 'INVALID_REQUEST');
  }
}

function checkDeparture(state: TripState, item: TripDeparture, oldId?: string): void {
  validateDepartureMeetings(item);
  const start = ms(item.departureAt), end = ms(item.returnAt), fishingStart = ms(item.fishingStartAt), fishingEnd = ms(item.fishingEndAt);
  ensure([start, end, fishingStart, fishingEnd].every(Number.isFinite) && start <= fishingStart && fishingStart < fishingEnd && fishingEnd <= end, 'INVALID_REQUEST');
  const date = nyDate(item.departureAt);
  ensure(sunday(date) || validDate(item.configuredDate ?? '') && item.configuredDate === date && item.season !== undefined, 'INVALID_REQUEST');
  if (item.configuredDate !== undefined) ensure(item.configuredDate === date && validDate(item.configuredDate), 'INVALID_REQUEST');
  ensure(item.kind === 'local' ? item.catalogueId === STANDARD_CATALOGUE_ID : item.catalogueId === 'keys-v1', 'INVALID_REQUEST');
  if (item.operationalReady || item.published) assertCatalogueTiming(item);
  assertSundaySchedule(state, item);
  ensure(item.kind !== 'local' || item.activityChildLimit <= 10 && item.desiredChildLimit <= 10, 'INVALID_REQUEST');
  ensure(item.kind !== 'keys' || item.desiredChildLimit <= 15, 'INVALID_REQUEST');
  ensure(new Set(item.otherNonpayingChildren.map(row => row.id)).size === item.otherNonpayingChildren.length, 'INVALID_REQUEST');
  const plannedPayable = Math.min(item.desiredChildLimit, item.activityChildLimit) - nonpayingIds(item).length;
  ensure(item.minimumPaid <= plannedPayable, 'INVALID_REQUEST');
  if (item.transport.verified) {
    ensure(item.transport.driverAdults >= 1 && item.transport.totalSeats > item.transport.driverAdults + item.transport.otherAdults, 'INVALID_REQUEST');
    ensure(departureCapacity(state, item).minimumFeasible, 'INVALID_REQUEST');
  }
  const scheduled = (row: TripDeparture) => row.operationalReady || row.published === true || state.offers.some(offer => offer.departureId === row.id && offer.children.some(activeChild));
  for (const other of state.departures.filter(row => row.id !== oldId && row.status !== 'cancelled')) if (scheduled(item) && scheduled(other) && overlaps(item, other)) {
    ensure(item.ownerResourceId !== other.ownerResourceId && item.transport.vehicleId !== other.transport.vehicleId);
    ensure(!nonpayingIds(item).some(id => nonpayingIds(other).includes(id)));
  }
}
function departureReady(state: TripState, item: TripDeparture, now: Date): void {
  ensure(item.status === 'draft' || item.status === 'confirmed');
  ensure(ms(item.departureAt) > now.getTime() && item.operationalReady && item.pickupHub.permissionConfirmed && item.transport.verified && item.transport.driverAdults >= 1);
  ensure(departureCapacity(state, item).minimumFeasible);
  const times = [item.departureAt, item.fishingStartAt, item.fishingEndAt, item.returnAt].map(ms);
  ensure(times.every(Number.isFinite) && times[0]! <= times[1]! && times[1]! < times[2]! && times[2]! <= times[3]!, 'INVALID_REQUEST');
  validateDepartureMeetings(item); assertSundaySchedule(state, item);
}
function offerable(state: TripState, item: TripDeparture, now: Date): void {
  departureReady(state, item, now);
  ensure(hasTripVenue(item), 'INVALID_REQUEST');
  assertCatalogueTiming(item);
}
function blockedPaymentRoute(state: TripState, offer: TripOffer): boolean { const anchor = paymentAnchor(state, offer); return anchor.paymentUnknown || Boolean(anchor.cardOrder && !anchor.invoice) || anchor.invoice !== null && (!['paid', 'void'].includes(anchor.invoice.status) || !anchor.invoice.allPaymentsReconciled); }
function unappliedPayment(state: TripState, offer: TripOffer): boolean { return state.receipts.some(row => row.offerId === paymentAnchor(state, offer).id && row.unappliedMinor > 0); }
function refreshOneOffer(state: TripState, offer: TripOffer): void {
  for (const child of offer.children) {
    if (child.status === 'cancelled' || child.cancellationReceivedAt || child.status === 'reconciliation_required') continue;
    child.status = offer.acceptedAt && paidMinor(state, offer, child) >= child.amountMinor ? 'confirmed' : 'held';
  }
  if (paymentAnchor(state, offer).paymentUnknown || unappliedPayment(state, offer)) offer.status = 'reconciliation_required';
  else if (offer.children.every(row => row.status === 'cancelled')) offer.status = offer.expirationRequestedAt ? 'expired' : 'cancelled';
  else if (offer.children.some(row => row.status === 'reconciliation_required')) offer.status = 'reconciliation_required';
  else if (offer.children.filter(activeChild).every(row => row.status === 'confirmed')) offer.status = 'confirmed';
  else if (paidMinor(state, offer) > 0) offer.status = 'partially_paid';
  else if (offer.acceptedAt) offer.status = 'accepted';
  else offer.status = offer.deliveryState === 'sent' ? 'offered' : offer.deliveryState === 'unknown' ? 'reconciliation_required' : 'pending_delivery';
}
function refreshOffer(state: TripState, offer: TripOffer): void {
  const components = bundleOffers(state, offer); for (const component of components) refreshOneOffer(state, component);
  if (!offer.weekBundleId) return;
  const anchor = paymentAnchor(state, offer), children = components.flatMap(row => row.children), active = children.filter(activeChild);
  if (anchor.paymentUnknown || unappliedPayment(state, anchor) || children.some(child => child.status === 'reconciliation_required')) anchor.status = 'reconciliation_required';
  else if (!active.length) anchor.status = anchor.expirationRequestedAt ? 'expired' : 'cancelled';
  else if (active.every(child => child.status === 'confirmed')) anchor.status = 'confirmed';
  else if (components.some(component => paidMinor(state, component) > 0)) anchor.status = 'partially_paid';
  else if (anchor.acceptedAt) anchor.status = 'accepted';
}
function restoreCredit(state: TripState, offer: TripOffer, child: TripQuoteChild, context: TripCommandContext): number {
  const allocations = offerAllocations(state, offer, child).filter(row => !row.restoredAt);
  const amount = sum(allocations.map(row => row.amountMinor));
  if (amount === 0) return 0;
  const at = context.now.toISOString();
  for (const allocation of allocations) allocation.restoredAt = at;
  state.creditLedger.push({ id: context.newId(), householdId: offer.householdId, amountMinor: amount, kind: 'cancellation_credit', offerId: offer.id, childId: child.childId, allocationIds: allocations.map(row => row.id), at });
  child.creditRestoredMinor += amount;
  return amount;
}
function finalizeCancellation(state: TripState, offer: TripOffer, child: TripQuoteChild, context: TripCommandContext, discretionaryCredit?: boolean): void {
  if (child.cancellationFinalizedAt && discretionaryCredit === undefined) return;
  ensure(!blockedPaymentRoute(state, offer));
  ensure(!unappliedPayment(state, offer));
  const received = child.cancellationReceivedAt ?? context.now.toISOString();
  const timely = child.cancellationReason === 'parent' && ms(offer.snapshot.departureAt) - ms(received) >= 24 * 3600_000;
  if (discretionaryCredit === true || discretionaryCredit === undefined && timely) restoreCredit(state, offer, child, context);
  child.status = 'cancelled'; child.cancellationFinalizedAt ??= context.now.toISOString();
}
function finalizePending(state: TripState, offer: TripOffer, context: TripCommandContext): void {
  if (blockedPaymentRoute(state, offer) || unappliedPayment(state, offer)) return;
  for (const component of bundleOffers(state, offer)) {
    for (const child of component.children.filter(row => row.cancellationReceivedAt && !row.cancellationFinalizedAt)) {
      if (child.cancellationReason === 'parent') finalizeCancellation(state, component, child, context);
    }
    if (component.expirationRequestedAt) for (const child of component.children.filter(activeChild)) {
      if (child.status === 'confirmed') continue;
      if (paidMinor(state, component, child) > 0) { child.status = 'reconciliation_required'; continue; }
      child.status = 'cancelled'; child.cancellationFinalizedAt = context.now.toISOString();
    }
  }
  refreshOffer(state, offer);
}
export function closeUnissuedCardOrder(state: TripState, offer: TripOffer, ownerId: string, context: TripCommandContext): void {
  ensure(offer.cardOrder && !offer.invoice);
  offer.exceptions.push({ at: context.now.toISOString(), actorAccountId: ownerId, childIds: [], grantCredit: false,
    note: 'Verified that no invoice exists for interrupted card order ' + offer.cardOrder!.id });
  delete offer.cardOrder;
  finalizePending(state, offer, context);
  refreshOffer(state, offer);
}
function addAllocation(state: TripState, offer: TripOffer, amount: number, source: 'receipt' | 'credit', sourceId: string, context: TripCommandContext, receivedAt?:string): number {
  let remainder = amount;
  for (const component of paymentOffers(state, offer)) for (const child of component.children) {
    if (!activeChild(child) || child.cancellationReceivedAt && (!receivedAt || child.cancellationFinalizedAt || ms(receivedAt)>ms(child.cancellationReceivedAt))) continue;
    const allocated = Math.min(remainder, Math.max(0, child.amountMinor - paidMinor(state, component, child)));
    if (allocated > 0) state.allocations.push({ id: context.newId(), householdId: component.householdId, offerId: component.id, childId: child.childId, amountMinor: allocated, source, sourceId, restoredAt: null });
    remainder -= allocated;
  }
  return remainder;
}
function recordReceipt(state: TripState, offer: TripOffer, input: { source: 'cash' | 'stripe'; paymentKey: string; providerEventId?: string; amountMinor: number; receivedAt: string }, context: TripCommandContext): { receiptId: string; replayed: boolean } {
  ensure(paymentAnchor(state, offer).id === offer.id, 'INVALID_REQUEST');
  const existing = state.receipts.find(row => row.paymentKey === input.paymentKey || input.providerEventId && row.providerEvents.includes(input.providerEventId));
  if (existing) {
    ensure(existing.paymentKey === input.paymentKey && existing.offerId === offer.id && existing.amountMinor === input.amountMinor);
    return { receiptId: existing.id, replayed: true };
  }
  ensure(ms(input.receivedAt) <= context.now.getTime(), 'INVALID_REQUEST');
  // Stripe paid_at is second precision. A payment on an invoice attached only
  // after acceptance cannot predate delivery merely because its timestamp was
  // rounded down within that same second. Deadlines/cancellation stay exact.
  const sentLowerBound=offer.sentAt?(input.source==='stripe'?Math.floor(ms(offer.sentAt)/1000)*1000:ms(offer.sentAt)):Infinity;
  const late = !offer.sentAt || !offer.paymentDeadline || ms(input.receivedAt) < sentLowerBound || ms(input.receivedAt) > ms(offer.paymentDeadline) || offer.expirationRequestedAt && ms(input.receivedAt)>ms(offer.expirationRequestedAt) || paymentOffers(state, offer).every(component => component.children.every(row => !activeChild(row)));
  const id = context.newId(), remainder = late || offer.paymentUnknown ? input.amountMinor : addAllocation(state, offer, input.amountMinor, 'receipt', id, context,input.receivedAt);
  state.receipts.push({ id, householdId: offer.householdId, offerId: offer.id, source: input.source, paymentKey: input.paymentKey, amountMinor: input.amountMinor, unappliedMinor: remainder, receivedAt: input.receivedAt, providerEvents: input.providerEventId ? [input.providerEventId] : [], resolution: remainder > 0 ? 'reconciliation_required' : 'allocated' });
  if (remainder > 0) offer.status = 'reconciliation_required';
  refreshOffer(state, offer);
  return { receiptId: id, replayed: false };
}

/** Apply Stripe observations under the existing workspace lock, using the same
 * receipt keys and per-child allocation rules as owner reconciliation. */
export function settleCardPayments(state: TripState, offer: TripOffer, payments: { id: string; amountMinor: number; receivedAt: string }[],
  status: 'open' | 'paid' | 'void' | 'uncollectible', context: TripCommandContext): boolean {
  const invoice = offer.invoice;
  if (!invoice) throw new AppError('CONFLICT');
  let changed = false;
  for (const payment of payments) {
    const result = recordReceipt(state, offer, { source: 'stripe', paymentKey: 'stripe:stripe:' + payment.id,
      providerEventId: 'lookup:' + payment.id, amountMinor: payment.amountMinor, receivedAt: payment.receivedAt }, context);
    if (!result.replayed) changed = true;
  }
  if (status !== 'open' && (!invoice.allPaymentsReconciled || invoice.status !== status)) {
    if (invoice.allPaymentsReconciled && invoice.status === 'paid') throw new AppError('CONFLICT');
    if (status === 'paid') ensure(payments.reduce((total, payment) => total + payment.amountMinor, 0) === invoice.amountMinor);
    invoice.status = status;
    invoice.allPaymentsReconciled = true;
    finalizePending(state, offer, context);
    refreshOffer(state, offer);
    changed = true;
  }
  return changed;
}

/** Native caller locks/rechecks workspace, actor/session/membership and operation
 * replay first. This pure reducer adds domain revisions and atomic failure. */
export function applyTripCommand(initial: TripState, actor: TripActor, input: TripCommand, context: TripCommandContext): { state: TripState; reply: TripReply } {
  const parsed = tripCommandSchema.safeParse(input);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  if (initial.version !== TRIP_VERSION || !uuid.test(actor.accountId) || !['parent', 'owner'].includes(actor.role) || !Number.isFinite(context.now.getTime())) fail('INVALID_REQUEST');
  const command = parsed.data, state = structuredClone(initial), now = context.now.toISOString();
  const parent = actor.role === 'parent' && command.type !== 'household.create' ? ownHousehold(state, actor) : undefined;
  if (actor.role === 'parent' && !(parentTripCommandTypes as readonly string[]).includes(command.type)) fail('FORBIDDEN');
  if (actor.role === 'owner' && !([...ownerTripCommandTypes, ...internalTripCommandTypes] as readonly string[]).includes(command.type)) fail('FORBIDDEN');
  ensure(command.expectedRevision === (actor.role === 'owner' ? state.revision : parent?.revision ?? 0));
  const touched = new Set<string>();
  let reply: Omit<TripReply, 'revision'> = { status: 'saved' };
  const nextId = () => { const id = context.newId(); ensure(uuid.test(id), 'INVALID_REQUEST'); return id; };
  const ctx = { ...context, newId: nextId };
  const targetOffer = () => { const row = offerFor(state, actor, 'offerId' in command ? command.offerId : ''); touched.add(row.householdId); return row; };
  if (command.type === 'household.create') {
    ensure(actor.role === 'parent', 'FORBIDDEN'); ensure(!state.households.some(row => row.ownerAccountId === actor.accountId)); ensure(command.profile.contactConsent, 'INVALID_REQUEST');
    ensure(actor.householdId === undefined); const id = nextId(); ensure(!state.households.some(row => row.id === id));
    state.households.push({ id, ownerAccountId: actor.accountId, revision: 0, profile: command.profile, children: [], availability: [], seasonal: [], createdAt: now }); touched.add(id); reply = { id, householdId: id, status: 'saved' };
  } else if (command.type === 'household.update') {
    parent!.profile = command.profile;
    if (command.tripWhatsAppOptIn === true) {
      const phoneE164 = normalizeTripPhone(command.profile.phone);
      ensure(command.profile.contactConsent && phoneE164, 'INVALID_REQUEST');
      parent!.tripWhatsAppConsent = { version: TRIP_WHATSAPP_CONSENT_VERSION, accountId: actor.accountId, phoneE164: phoneE164!, confirmedAt: now };
    } else if (command.tripWhatsAppOptIn === false || !currentTripWhatsAppConsent(parent!)) delete parent!.tripWhatsAppConsent;
    touched.add(parent!.id); reply.householdId = parent!.id;
  } else if (command.type === 'child.save') {
    const family = parent ?? fail('FORBIDDEN');
    const existing = command.childId ? family.children.find(row => row.id === command.childId) ?? fail('NOT_FOUND') : undefined;
    ensure(existing || family.children.length < 15);
    if (existing) {
      const oldMedia = existing.mediaUse; Object.assign(existing, command.child);
      if (oldMedia !== existing.mediaUse) ensure(!state.offers.some(row => row.householdId === family.id && row.children.some(child => child.childId === existing.id && activeChild(child))));
    } else family.children.push({ id: nextId(), ...command.child });
    touched.add(family.id); reply.id = existing?.id ?? family.children.at(-1)!.id;
  } else if (command.type === 'availability.save') {
    const family = parent ?? fail('FORBIDDEN'), child = family.children.find(row => row.id === command.childId) ?? fail('NOT_FOUND');
    ensure(isCurrentTripChildEligible(child), 'INVALID_REQUEST');
    ensure(command.options.every(row => sunday(row.date) || validDate(row.date) && state.departures.some(item =>
      isTripDeparturePublished(item) && item.configuredDate === row.date && nyDate(item.departureAt) === row.date && item.kind === row.kind)), 'INVALID_REQUEST');
    ensure(new Set(command.options.map(row => `${row.date}:${row.kind}`)).size === command.options.length, 'INVALID_REQUEST');
    const existing = command.requestId ? family.availability.find(row => row.id === command.requestId) ?? fail('NOT_FOUND') : undefined;
    if (existing) ensure(existing.childId === command.childId, 'INVALID_REQUEST');
    const history = existing?.history ?? [];
    if (existing) history.push({ selection: existing.selection, options: existing.options, note: existing.note, status: existing.status, replacedAt: now });
    const options = command.options.map(option => {
      const previous = existing?.options.find(row => row.date===option.date && row.kind===option.kind);
      const sameAreas = previous && previous.pickupAreas.length===option.pickupAreas.length && previous.pickupAreas.every(area => option.pickupAreas.includes(area));
      return sameAreas && previous.meetingChoices ? {...option,meetingChoices:structuredClone(previous.meetingChoices),...(previous.onlySelectedMeetings ? {onlySelectedMeetings:true} : {})} : option;
    });
    const value = { id: existing?.id ?? nextId(), childId: command.childId, selection: command.selection, options, note: command.note, status: 'interested' as const, createdAt: existing?.createdAt ?? now, history };
    if (existing) Object.assign(existing, value); else family.availability.push(value);
    touched.add(family.id); reply.id = value.id;
  } else if (command.type === 'availability.choose_meeting') {
    const family = parent ?? fail('FORBIDDEN'), item = departure(state,command.departureId);
    ensure(availableToFamily(item,family,context.now),'NOT_FOUND');
    chooseDepartureMeeting(state,family,command.requestId,groupSummary(state,item,new Set()),command.meetingId,command.mode,now);
    touched.add(family.id); reply.id = command.requestId;
  } else if (command.type === 'availability.withdraw') {
    const family = parent ?? fail('FORBIDDEN'), request = family.availability.find(row => row.id === command.requestId) ?? fail('NOT_FOUND');
    if (request.status !== 'withdrawn') request.history.push({ selection: request.selection, options: request.options, note: request.note, status: request.status, replacedAt: now });
    request.status = 'withdrawn'; touched.add(family.id); reply.id = request.id;
  } else if (command.type === 'seasonal.save') {
    const family = parent ?? fail('FORBIDDEN'); ensure(command.childIds.every(id => family.children.some(row => row.id === id)), 'NOT_FOUND');
    ensure(command.childIds.every(id => isCurrentTripChildEligible(family.children.find(row => row.id === id)!)), 'INVALID_REQUEST');
    ensure(new Set(command.periods).size === command.periods.length && command.possibleWeeks.every(value => validDate(value) && Number(value.slice(0, 4)) === command.year), 'INVALID_REQUEST');
    const existing = family.seasonal.find(row => row.season === command.season && row.year === command.year);
    if (existing) {
      existing.history ??= [];
      existing.history.push({ childIds: existing.childIds, periods: existing.periods, possibleWeeks: existing.possibleWeeks, pickupAreas: existing.pickupAreas, note: existing.note, status: existing.status, replacedAt: now });
    }
    const value = { id: existing?.id ?? nextId(), season: command.season, year: command.year, childIds: command.childIds, periods: command.periods, possibleWeeks: command.possibleWeeks, pickupAreas: command.pickupAreas, note: command.note, status: 'interested' as const };
    if (existing) Object.assign(existing, value); else family.seasonal.push(value);
    touched.add(family.id); reply.id = value.id;
  } else if (command.type === 'seasonal.withdraw') {
    const family = parent ?? fail('FORBIDDEN'), interest = family.seasonal.find(row => row.season === command.season && row.year === command.year) ?? fail('NOT_FOUND'); interest.status = 'withdrawn'; touched.add(family.id); reply.id = interest.id;
  } else if (command.type === 'prices.update') {
    ensure(command.local.siblingMinor <= command.local.firstMinor && command.keys.siblingMinor <= command.keys.firstMinor, 'INVALID_REQUEST');
    ensure(command.local.firstMinor === STANDARD_TRIP_PRICES.firstMinor && command.local.siblingMinor === STANDARD_TRIP_PRICES.siblingMinor, 'INVALID_REQUEST');
    state.prices = { local: command.local, keys: command.keys }; state.priceVersion++;
  } else if (command.type === 'departure.save') {
    const old = command.departureId ? departure(state, command.departureId) : undefined;
    if (old) ensure(old.status === 'draft' && !state.offers.some(row => row.departureId === old.id && row.children.some(activeChild)));
    const value: TripDeparture = { ...command.departure, catalogueId: command.departure.catalogueId ?? (command.departure.kind === 'local' ? STANDARD_CATALOGUE_ID : 'keys-v1'), published: command.departure.published ?? false,
      id: old?.id ?? nextId(), timeZone: TRIP_TIME_ZONE, status: 'draft', revision: (old?.revision ?? 0) + 1, attendance: old?.attendance ?? [] };
    checkDeparture(state, value, old?.id);
    if (old) state.departures.splice(state.departures.indexOf(old), 1, value); else state.departures.push(value); reply.id = value.id;
  } else if (command.type === 'departure.publish') {
    const item = departure(state, command.departureId); ensure(item.status === 'draft' || item.status === 'confirmed');
    if (command.published) { assertCatalogueTiming(item); ensure(item.configuredDate === nyDate(item.departureAt) || sunday(nyDate(item.departureAt)), 'INVALID_REQUEST'); }
    item.published = command.published; assertSundaySchedule(state, item); item.revision++; reply.id = item.id;
  } else if (command.type === 'departure.archive') {
    const item = departure(state, command.departureId); ensure(item.status === 'draft' && !state.offers.some(offer => offer.departureId === item.id && offer.children.some(activeChild)));
    item.published = false; item.status = 'cancelled'; item.revision++; reply.id = item.id;
  } else if (command.type === 'week.save') {
    const existing = command.weekId ? state.weeks?.find(row => row.id === command.weekId) ?? fail('NOT_FOUND') : undefined;
    const week: TripWeek = { ...command.week, id: existing?.id ?? nextId(), revision: (existing?.revision ?? 0) + 1 };
    weekComponents(state, week);
    if (existing) Object.assign(existing, week); else (state.weeks ??= []).push(week); reply.id = week.id;
  } else if (command.type === 'week.request') {
    const family = parent ?? fail('FORBIDDEN'), week = state.weeks?.find(row => row.id === command.weekId && row.published) ?? fail('NOT_FOUND');
    const components = weekComponents(state, week); ensure(components.length === week.componentCount && components.every(component => ms(component.departureAt) > context.now.getTime()));
    ensure(week.revision===command.weekRevision && components.length===command.dates.length &&
      components.every((component,index)=>nyDate(component.departureAt)===command.dates[index]));
    ensure(command.childIds.every(id => family.children.some(child => child.id === id)), 'NOT_FOUND');
    ensure(command.childIds.every(id => { const child = family.children.find(row => row.id === id)!; return isCurrentTripChildEligible(child) && components.every(component => child.mediaUse === (component.mediaGroup === 'yes')); }), 'INVALID_REQUEST');
    const existing = family.weekInterests?.find(row => row.weekId === week.id), history = existing?.history ?? [];
    if (existing) history.push({ weekRevision: existing.weekRevision, dates: existing.dates, ...(existing.components ? {components:existing.components} : {}), childIds: existing.childIds, status: existing.status, note: existing.note, replacedAt: now });
    const interest = { id: existing?.id ?? nextId(), weekId: week.id, weekRevision: week.revision, title: week.title, startDate: week.startDate,
      dates: components.map(component => nyDate(component.departureAt)),
      components:components.map(component => ({departureId:component.id, date:nyDate(component.departureAt), kind:component.kind})), childIds: command.childIds, status: 'interested' as const, note: command.note, requestedAt: existing?.requestedAt ?? now, history };
    if (existing) Object.assign(existing, interest); else (family.weekInterests ??= []).push(interest); touched.add(family.id); reply.id = interest.id;
  } else if (command.type === 'week.withdraw') {
    const family = parent ?? fail('FORBIDDEN'), interest = family.weekInterests?.find(row => row.id === command.interestId) ?? fail('NOT_FOUND');
    if (interest.status !== 'withdrawn') interest.history.push({ weekRevision: interest.weekRevision, dates: interest.dates, ...(interest.components ? {components:interest.components} : {}), childIds: interest.childIds, status: interest.status, note: interest.note, replacedAt: now });
    interest.status = 'withdrawn'; touched.add(family.id); reply.id = interest.id;
  } else if (command.type === 'week.offer.prepare') {
    const week = state.weeks?.find(row => row.id === command.weekId) ?? fail('NOT_FOUND'), components = weekComponents(state, week, true);
    const bundleId = nextId(), family = household(state, command.householdId); ensure(command.childIds.length <= 2, 'INVALID_REQUEST');
    ensure(!command.meetingIds || Object.keys(command.meetingIds).every(id => week.departureIds.includes(id)), 'INVALID_REQUEST');
    let working = state; const prepared: TripOffer[] = [];
    for (const item of components) {
      ensure(sum(working.offers.filter(offer => offer.departureId === item.id && offer.householdId === family.id).map(offer => offer.children.filter(activeChild).length)) + command.childIds.length <= 2, 'INVALID_REQUEST');
      const sub = applyTripCommand(working, actor, { type: 'offer.prepare', operationId: nextId(), expectedRevision: working.revision,
        departureId: item.id, householdId: family.id, childIds: command.childIds, ownerNote: command.ownerNote, requestBindings: [],
        ...(command.meetingIds?.[item.id] ? { meetingId: command.meetingIds[item.id] } : {}) }, ctx);
      working = sub.state;
      prepared.push(working.offers.find(offer => offer.id === sub.reply.offerId)!);
    }
    // Inner reducers clone state. Resolve every component in the final clone.
    const componentOffers = prepared.map(offer => working.offers.find(row => row.id === offer.id)!);
    for (const offer of componentOffers) {
      const price = week.prices!.find(row => row.departureId === offer.departureId)!;
      offer.weekBundleId = bundleId;
      offer.snapshot.packageComponent = { bundleId, weekTitle: week.title, firstMinor: price.firstMinor, secondMinor: price.secondMinor, cancellationBasis: 'actual_component_paid_value' };
      for (const child of offer.children) child.amountMinor = child.fareTier === 'first' ? price.firstMinor : price.secondMinor;
    }
    ensure(sum(componentOffers.flatMap(offer => offer.children.map(child => child.amountMinor))) <= 100_000_000, 'INVALID_REQUEST');
    const anchor = componentOffers[0]!;
    const bundle: TripWeekBundle = { id: bundleId, version: TRIP_WEEK_VERSION, quoteId: anchor.quoteId, householdId: family.id,
      weekId: week.id, weekRevision: week.revision, title: week.title, startDate: week.startDate, paymentOfferId: anchor.id,
      componentOfferIds: componentOffers.map(offer => offer.id), components: componentOffers.map(offer => ({ ...week.prices!.find(row => row.departureId === offer.departureId)!, offerId: offer.id, date: offer.snapshot.date })),
      terms: structuredClone(week.terms!), createdAt: now };
    (working.weekBundles ??= []).push(bundle); Object.assign(state, working);
    reply = { bundleId, offerId: anchor.id, offerIds: bundle.componentOfferIds, householdId: family.id, status: 'pending_delivery' };
  } else if (command.type === 'week.accept') {
    const bundle = state.weekBundles?.find(row => row.id === command.bundleId && row.householdId === parent?.id) ?? fail('NOT_FOUND');
    ensure(command.quoteId === bundle.quoteId && command.components.length === bundle.componentOfferIds.length && new Set(command.components.map(row => row.offerId)).size === command.components.length &&
      command.components.every(row => bundle.componentOfferIds.includes(row.offerId)), 'INVALID_REQUEST');
    let working = state;
    for (const component of command.components) {
      const family = household(working, bundle.householdId);
      working = applyTripCommand(working, actor, { type: 'offer.accept', operationId: nextId(), expectedRevision: family.revision, ...component }, { ...ctx, weekBundleId: bundle.id }).state;
    }
    Object.assign(state, working); reply = { bundleId: bundle.id, offerId: bundle.paymentOfferId, offerIds: bundle.componentOfferIds, status: state.offers.find(row => row.id === bundle.paymentOfferId)!.status };
  } else if (command.type === 'departure.confirm') {
    // Confirmation fulfills the accepted historical quote. Only prospective
    // quote creation requires the current catalogue version.
    const item = departure(state, command.departureId); departureReady(state, item, context.now); const capacity = departureCapacity(state, item);
    if (item.catalogueId || state.offers.some(offer => offer.departureId === item.id && offer.snapshot.catalogue?.version === TRIP_CATALOGUE_VERSION)) ensure(hasTripVenue(item), 'INVALID_REQUEST');
    ensure(capacity.paidChildren >= item.minimumPaid && capacity.occupiedPayingChildren <= capacity.maximumPayingChildren); item.status = 'confirmed'; item.revision++; reply.id = item.id;
  } else if (command.type === 'departure.attendance') {
    const item = departure(state, command.departureId);
    ensure(nonpayingIds(item).includes(command.childId) || state.offers.some(row => row.departureId === item.id && row.children.some(child => child.childId === command.childId && child.status === 'confirmed')), 'NOT_FOUND');
    const old = item.attendance.find(row => row.childId === command.childId); const value = { childId: command.childId, present: command.present, recordedAt: now };
    if (old) Object.assign(old, value); else item.attendance.push(value); item.revision++; reply.id = item.id;
  } else if (command.type === 'offer.prepare') {
    const item = departure(state, command.departureId), family = household(state, command.householdId); offerable(state, item, context.now);
    const children = command.childIds.map(id => family.children.find(row => row.id === id) ?? fail('NOT_FOUND'));
    ensure(children.every(isCurrentTripChildEligible), 'INVALID_REQUEST');
    ensure(children.every(child => !nonpayingIds(item).includes(child.id)));
    ensure(new Set(command.requestBindings.map(row => row.childId)).size === command.requestBindings.length && command.requestBindings.every(binding => children.some(child => child.id === binding.childId)), 'INVALID_REQUEST');
    const requestGroups = new Map(children.map(child => {
      const binding = command.requestBindings.find(row => row.childId === child.id);
      const requests = family.availability.filter(row => row.childId === child.id && row.status === 'interested' && (binding ? row.id === binding.requestId : row.options.some(option => option.date === nyDate(item.departureAt) && option.kind === item.kind)));
      if (binding) ensure(requests.length === 1, 'NOT_FOUND');
      return [child.id, requests.map(row => row.id)];
    }));
    ensure(children.every(child => child.mediaUse === (item.mediaGroup === 'yes')));
    const meeting = departureMeetings(item).find(m => m.id === (command.meetingId ?? item.pickupHub.id)) ?? fail('INVALID_REQUEST');
    const room = departureCapacity(state,item);
    ensure(room.availablePayingChildren >= children.length && (meeting.mode === 'dropoff' || room.remainingTransportPlaces >= children.length));
    for (const child of children) for (const previous of state.offers) if (previous.children.some(row => row.childId === child.id && activeChild(row))) ensure(!overlaps(item, previous.snapshot));
    const existingSiblings = sum(state.offers.filter(row => row.departureId === item.id && row.householdId === family.id).map(row => row.children.filter(activeChild).length));
    if (item.kind === 'local') ensure(existingSiblings + children.length <= 2, 'INVALID_REQUEST');
    const price = state.prices[item.kind], id = nextId();
    if (item.kind === 'local') ensure(price.firstMinor === STANDARD_TRIP_PRICES.firstMinor && price.siblingMinor === STANDARD_TRIP_PRICES.siblingMinor);
    const offer: TripOffer = {
      id, quoteId: nextId(), householdId: family.id, departureId: item.id, priceVersion: state.priceVersion,
      snapshot: { catalogue: item.kind === 'local' ? { ...STANDARD_TRIP_TERMS } : { version: TRIP_CATALOGUE_VERSION, id: 'keys-v1', fishingMinutes: (ms(item.fishingEndAt) - ms(item.fishingStartAt)) / 60000,
        overallMinutes: (ms(item.returnAt) - ms(item.departureAt)) / 60000 }, ...(item.season ? { season: item.season } : {}),
        kind: item.kind, date: nyDate(item.departureAt), ...(item.venue ? {venue:item.venue} : {}), pickupHubId: meeting.id, pickupHubLabel: meeting.label, ...(command.meetingId ? {meeting:{...meeting}} : {}), departureAt: item.departureAt, returnAt: item.returnAt, fishingStartAt: item.fishingStartAt, fishingEndAt: item.fishingEndAt, equipment: item.equipment, water: item.water, mediaGroup: item.mediaGroup, termsVersion: TRIP_VERSION },
      children: children.map((child, index) => ({ childId: child.id, childName: child.name, requestGroupIds: requestGroups.get(child.id)!, requestGroupSelections: requestGroups.get(child.id)!.map(id => ({ id, selection: family.availability.find(row => row.id === id)!.selection })), fareTier: existingSiblings + index === 0 ? 'first' : 'sibling', amountMinor: existingSiblings + index === 0 ? price.firstMinor : price.siblingMinor, status: 'held', cancellationReceivedAt: null, cancellationReason: null, cancellationFinalizedAt: null, creditRestoredMinor: 0 })),
      deliveryState: 'pending_delivery', preparedAt: now, sentAt: null, paymentDeadline: null, acceptedAt: null, status: 'pending_delivery', invoice: null, paymentUnknown: false, expirationRequestedAt: null, ownerNote: command.ownerNote, exceptions: [],
    };
    state.offers.push(offer); touched.add(family.id); reply = { id, offerId: id, status: offer.status };
  } else if (command.type === 'delivery.record_sent') {
    const offer = targetOffer(); ensure(offer.deliveryState === 'pending_delivery' || offer.deliveryState === 'unknown');
    ensure(paymentAnchor(state, offer).id === offer.id, 'INVALID_REQUEST');
    const components = paymentOffers(state, offer);
    ensure(components.every(component => component.children.some(activeChild) && !component.children.some(row => row.cancellationReceivedAt)));
    const sentAt = ms(command.sentAt), departureAt = ms(offer.snapshot.departureAt);
    ensure(sentAt >= ms(offer.preparedAt) && sentAt <= context.now.getTime() && sentAt < departureAt, 'INVALID_REQUEST');
    const deadline = command.shortNoticeDeadline ? ms(command.shortNoticeDeadline) : sentAt + 48 * 3600_000;
    ensure(deadline > context.now.getTime() && deadline > sentAt && deadline <= departureAt && deadline <= sentAt + 48 * 3600_000, 'INVALID_REQUEST');
    for (const component of components) { component.deliveryState = 'sent'; component.sentAt = new Date(sentAt).toISOString(); component.paymentDeadline = new Date(deadline).toISOString(); }
    refreshOffer(state, offer); reply = { offerId: offer.id, status: offer.status };
  } else if (command.type === 'delivery.record_unknown') { const offer = targetOffer(); ensure(paymentAnchor(state, offer).id === offer.id && offer.deliveryState !== 'sent'); for (const component of paymentOffers(state, offer)) { component.deliveryState = 'unknown'; component.status = 'reconciliation_required'; } reply = { offerId: offer.id, status: offer.status };
  } else if (command.type === 'offer.accept') {
    const offer = targetOffer(); ensure(actor.role === 'parent', 'FORBIDDEN');
    ensure(!offer.weekBundleId || context.weekBundleId === offer.weekBundleId, 'FORBIDDEN');
    if (!offer.acceptedAt) assertSundaySchedule(state, departure(state, offer.departureId));
    ensure(offer.deliveryState === 'sent' && offer.paymentDeadline && context.now.getTime() <= ms(offer.paymentDeadline) && !offer.expirationRequestedAt && !offer.children.some(row => row.cancellationReceivedAt));
    ensure(command.quoteId === offer.quoteId && command.acceptedDate === offer.snapshot.date && command.pickupHubId === offer.snapshot.pickupHubId, 'INVALID_REQUEST');
    for (const child of offer.children) for (const requestId of child.requestGroupIds) {
      ensure(!state.offers.some(other => other.id !== offer.id && other.householdId === offer.householdId && other.acceptedAt && other.children.some(item => item.childId === child.childId && activeChild(item) && item.requestGroupIds.includes(requestId) && (child.requestGroupSelections.some(row => row.id === requestId && row.selection === 'any') || item.requestGroupSelections.some(row => row.id === requestId && row.selection === 'any') || other.snapshot.date === offer.snapshot.date && other.snapshot.kind === offer.snapshot.kind))));
    }
    offer.acceptedAt ??= now; refreshOffer(state, offer); reply = { offerId: offer.id, status: offer.status };
  } else if (command.type === 'offer.apply_credit') {
    const offer = targetOffer(); ensure(paymentAnchor(state, offer).id === offer.id && paymentOffers(state, offer).every(component => component.acceptedAt && !component.expirationRequestedAt && !component.children.some(child => child.cancellationReceivedAt)) && !blockedPaymentRoute(state, offer) && offer.paymentDeadline && context.now.getTime() <= ms(offer.paymentDeadline));
    ensure(command.amountMinor <= householdCreditMinor(state, offer.householdId) && command.amountMinor <= dueMinor(state, offer));
    const ledgerId = nextId(), before = state.allocations.length; ensure(addAllocation(state, offer, command.amountMinor, 'credit', ledgerId, ctx) === 0);
    state.creditLedger.push({ id: ledgerId, householdId: offer.householdId, amountMinor: -command.amountMinor, kind: 'credit_spent', offerId: offer.id, childId: null, allocationIds: state.allocations.slice(before).map(row => row.id), at: now }); refreshOffer(state, offer); reply = { offerId: offer.id, status: offer.status, creditMinor: householdCreditMinor(state, offer.householdId) };
  } else if (command.type === 'invoice.attach') {
    const offer = targetOffer(); ensure(paymentAnchor(state, offer).id === offer.id && !offer.cardOrder && !offer.invoice && paymentOffers(state, offer).every(component => component.acceptedAt && !component.expirationRequestedAt) && offer.deliveryState === 'sent' && offer.paymentDeadline && context.now.getTime() <= ms(offer.paymentDeadline));
    const url = new URL(command.url); ensure(url.protocol === 'https:' && url.hostname === 'invoice.stripe.com' && !url.username && !url.password && !url.hash && !url.port, 'INVALID_REQUEST');
    ensure(command.amountMinor === dueMinor(state, offer) && !state.offers.some(row => row.invoice?.id === command.invoiceId));
    offer.invoice = { id: command.invoiceId, url: command.url, amountMinor: command.amountMinor, customerId:command.customerId,customerEmailBlind:command.customerEmailBlind,status: 'open', allPaymentsReconciled: false }; reply = { offerId: offer.id, status: offer.status };
  } else if (command.type === 'invoice.reconcile_closed') {
    const offer = targetOffer(); ensure(offer.invoice?.id === command.invoiceId, 'NOT_FOUND');
    if (command.status === 'paid') ensure(sum(state.receipts.filter(row => row.offerId === offer.id).map(row => row.amountMinor)) >= offer.invoice!.amountMinor);
    offer.invoice!.status = command.status; offer.invoice!.allPaymentsReconciled = true; offer.paymentUnknown = false; finalizePending(state, offer, ctx); refreshOffer(state, offer); reply = { offerId: offer.id, status: offer.status };
  } else if (command.type === 'payment.record_verified') {
    const offer = targetOffer(); ensure(offer.invoice?.id === command.invoiceId, 'NOT_FOUND');
    const result = recordReceipt(state, offer, { source: 'stripe', paymentKey: `stripe:${command.paymentKey}`, providerEventId: command.providerEventId, amountMinor: command.amountMinor, receivedAt: command.receivedAt }, ctx); reply = { ...result, offerId: offer.id, status: offer.status };
  } else if (command.type === 'cash.record_received') {
    const offer = targetOffer();
    // Keep the original quote stable while the invoice is being assembled.
    // After attachment, genuine cash retains its existing receipt and matching
    // path, including reconciliation of an overpayment or off-Stripe amount.
    ensure(!offer.cardOrder || Boolean(offer.invoice));
    const result = recordReceipt(state, offer, { source: 'cash', paymentKey: `cash:${command.receiptReference}`, amountMinor: command.amountMinor, receivedAt: now }, ctx); reply = { ...result, offerId: offer.id, status: offer.status };
  } else if (command.type === 'payment.link_cash_out_of_band') {
    const offer = targetOffer(); ensure(offer.invoice?.id === command.invoiceId, 'NOT_FOUND');
    const receipt = state.receipts.find(row => row.id === command.cashReceiptId && row.offerId === offer.id && row.source === 'cash') ?? fail('NOT_FOUND');
    ensure(receipt.amountMinor === command.amountMinor);
    const duplicate = state.receipts.find(row => row.providerEvents.includes(command.providerEventId)); ensure(!duplicate || duplicate.id === receipt.id);
    const replayed = receipt.providerEvents.includes(command.providerEventId); if (!replayed) receipt.providerEvents.push(command.providerEventId);
    reply = { offerId: offer.id, receiptId: receipt.id, replayed, status: offer.status };
  } else if (command.type === 'payment.record_unknown') { const offer = targetOffer(); offer.paymentUnknown = true; if (offer.invoice) offer.invoice.status = 'unknown'; offer.status = 'reconciliation_required'; reply = { offerId: offer.id, status: offer.status };
  } else if(command.type==='waitlist.save'){
    departure(state,command.departureId);const family=household(state,command.householdId);ensure(family.children.some(child=>child.id===command.childId),'NOT_FOUND');
    ensure(!state.offers.some(offer=>offer.departureId===command.departureId&&offer.householdId===family.id&&offer.children.some(child=>child.childId===command.childId&&activeChild(child))));
    const existing=state.waitlist.find(row=>row.departureId===command.departureId&&row.householdId===family.id&&row.childId===command.childId);
    if(existing){existing.status=command.status;existing.note=command.note;existing.updatedAt=now;reply={id:existing.id,status:existing.status};}
    else{const id=nextId();state.waitlist.push({id,householdId:family.id,childId:command.childId,departureId:command.departureId,status:command.status,note:command.note,createdAt:now,updatedAt:now});reply={id,status:command.status};}
    touched.add(family.id);
  } else if(command.type==='payment.resolve_unknown'){
    const offer=targetOffer();ensure(!offer.invoice);offer.paymentUnknown=false;
    offer.exceptions.push({at:now,actorAccountId:actor.accountId,childIds:[],grantCredit:false,note:command.note});
    finalizePending(state,offer,ctx);refreshOffer(state,offer);reply={offerId:offer.id,status:offer.status};
  } else if(command.type==='receipt.resolve_credit'){
    const receipt=state.receipts.find(row=>row.id===command.receiptId)??fail('NOT_FOUND'),offer=offerFor(state,actor,receipt.offerId);
    ensure(!blockedPaymentRoute(state, offer)&&command.amountMinor<=receipt.unappliedMinor);
    const id=nextId();receipt.unappliedMinor-=command.amountMinor;receipt.resolution=receipt.unappliedMinor?'reconciliation_required':'allocated';
    (receipt.creditResolutions??=[]).push({id,amountMinor:command.amountMinor,ownerAccountId:actor.accountId,note:command.note,at:now});
    state.creditLedger.push({id,householdId:receipt.householdId,kind:'reconciliation_credit',amountMinor:command.amountMinor,offerId:offer.id,childId:null,allocationIds:[],receiptId:receipt.id,at:now});
    touched.add(receipt.householdId);finalizePending(state,offer,ctx);refreshOffer(state,offer);reply={offerId:offer.id,status:offer.status,creditMinor:householdCreditMinor(state,receipt.householdId)};
  } else if (command.type === 'booking.cancel') {
    const offer = targetOffer(); ensure(actor.role !== 'parent' || command.reason === 'parent', 'FORBIDDEN');
    for (const id of command.childIds) {
      const child = offer.children.find(row => row.childId === id) ?? fail('NOT_FOUND');
      if (child.status === 'cancelled') continue;
      child.cancellationReceivedAt ??= now; child.cancellationReason ??= command.reason;
      if (blockedPaymentRoute(state, offer) || unappliedPayment(state, offer) || command.reason === 'owner') child.status = 'reconciliation_required';
      else finalizeCancellation(state, offer, child, ctx);
    }
    refreshOffer(state, offer); reply = { offerId: offer.id, status: offer.status, creditMinor: householdCreditMinor(state, offer.householdId) };
  } else if (command.type === 'booking.resolve_exception') {
    const offer = targetOffer();
    for (const id of command.childIds) { const child = offer.children.find(row => row.childId === id) ?? fail('NOT_FOUND'); ensure(child.cancellationReceivedAt || offer.expirationRequestedAt); finalizeCancellation(state, offer, child, ctx, command.grantCredit); }
    offer.exceptions.push({ at: now, actorAccountId: actor.accountId, childIds: command.childIds, grantCredit: command.grantCredit, note: command.note }); refreshOffer(state, offer); reply = { offerId: offer.id, status: offer.status, creditMinor: householdCreditMinor(state, offer.householdId) };
  } else if (command.type === 'offer.expire') {
    const offer = targetOffer(); ensure(paymentAnchor(state, offer).id === offer.id && offer.paymentDeadline && context.now.getTime() > ms(offer.paymentDeadline));
    for (const component of paymentOffers(state, offer)) component.expirationRequestedAt ??= now;
    if (blockedPaymentRoute(state, offer)) for (const component of paymentOffers(state, offer)) for (const child of component.children.filter(row => row.status !== 'confirmed' && activeChild(row))) child.status = 'reconciliation_required';
    finalizePending(state, offer, ctx); refreshOffer(state, offer); reply = { offerId: offer.id, status: offer.status };
  } else fail('INVALID_REQUEST');
  if(command.type==='offer.prepare')for(const row of state.waitlist)if(row.departureId===command.departureId&&row.householdId===command.householdId&&command.childIds.includes(row.childId)&&row.status==='waiting'){row.status='offered';row.updatedAt=now;}
  for (const id of touched) household(state, id).revision++;
  state.revision++;
  const relevant = actor.role === 'parent' ? state.households.find(row => row.ownerAccountId === actor.accountId) : undefined;
  ensure(state.creditLedger.every(row => Number.isSafeInteger(row.amountMinor)) && state.households.every(row => householdCreditMinor(state, row.id) >= 0));
  return { state, reply: { ...reply, revision: relevant?.revision ?? state.revision } };
}
