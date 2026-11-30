import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { applyTripCommand, initialTripState, dueMinor, departureCapacity, householdCreditMinor } from '../../src/features/individual-trips/engine.ts';
import type { TripActor, TripCommand, TripDepartureInput, TripState } from '../../src/features/individual-trips/contract.ts';
import { STANDARD_CATALOGUE_ID, tripFormatLabel } from '../../src/features/individual-trips/catalogue.ts';
import { publishedTripWeeks } from '../../src/features/individual-trips/week-catalogue.ts';
import { buildInvoiceOrder, settlePurchaseInvoice, cardOrderPayable } from '../../src/features/individual-trips/purchase-ledger.ts';
import { blindEmail } from '../../src/features/identity/crypto.ts';
import type { VerifiedTripInvoice } from '../../src/features/individual-trips/invoice-provider.ts';

const profile = { guardianName: 'Synthetic guardian', phone: '', pickupAreas: [], contactConsent: true, marketingConsent: false };
const now = new Date('2026-11-30T15:00:00Z'), owner: TripActor = { accountId: randomUUID(), role: 'owner' };
export function fullDay(date: string, overrides: Partial<TripDepartureInput> = {}): TripDepartureInput {
  return { kind: 'local', title: 'Synthetic full day', venue: 'Synthetic fishing venue', catalogueId: STANDARD_CATALOGUE_ID, published: true, desiredChildLimit: 10, activityChildLimit: 10,
    sonAttending: true, otherNonpayingChildren: [], transport: { verified: true, totalSeats: 12, driverAdults: 1, otherAdults: 0, vehicleId: 'fixture-vehicle' },
    ownerResourceId: 'actual-owner', minimumPaid: 1, operationalReady: true, pickupHub: { id: 'fixture-hub', label: 'Fixture hub', permissionConfirmed: true },
    departureAt: date + 'T12:00:00Z', returnAt: date + 'T20:00:00Z', fishingStartAt: date + 'T13:00:00Z', fishingEndAt: date + 'T19:00:00Z',
    mediaGroup: 'no', equipment: 'Supplied rod use and bait', water: 'Water', ...overrides };
}
function scenario(count = 2) {
  let state = initialTripState(); const parent: TripActor = { accountId: randomUUID(), role: 'parent' };
  const run = (actor: TripActor, input: Record<string, unknown>) => {
    const revision = actor.role === 'owner' ? state.revision : state.households.find(row => row.ownerAccountId === actor.accountId)?.revision ?? 0;
    const result = applyTripCommand(state, actor, { operationId: randomUUID(), expectedRevision: revision, ...input } as TripCommand, { now, newId: randomUUID }); state = result.state; return result.reply;
  };
  parent.householdId = run(parent, { type: 'household.create', profile }).householdId!;
  for (let index = 0; index < count; index++) run(parent, { type: 'child.save', child: { name: 'Fixture child ' + index, age: 9 + index, mediaUse: false, ownsRod: false, fishingExperience: '' } });
  return { get state() { return state; }, set state(value: TripState) { state = value; }, run, parent };
}

describe('V6 standard catalogue and configured dates', () => {
  it('quotes one child at15000 and two actual household siblings at25000, freezes the version and leaves historical labels exact', () => {
    const fx = scenario(), dep = fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-13', {venue:'Test pier'}) });
    const first = fx.run(owner, { type: 'offer.prepare', departureId: dep.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' });
    expect(fx.state.offers[0]!.children.map(child => child.amountMinor)).toEqual([15000]);
    fx.run(owner, { type: 'offer.prepare', departureId: dep.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[1]!.id], ownerNote: '' });
    expect(fx.state.offers.flatMap(offer => offer.children.map(child => child.amountMinor))).toEqual([15000, 10000]);
    expect(fx.state.offers[0]!.snapshot).toMatchObject({venue:"Test pier",pickupHubLabel:"Fixture hub"});
    expect(fx.state.offers[0]!.snapshot.catalogue).toMatchObject({ id: STANDARD_CATALOGUE_ID, fishingMinutes: 360, overallMinutes: 480, baitIncluded: true, rodUseIncluded: true, transportIncluded: true });
    expect(tripFormatLabel(fx.state.offers[0]!.snapshot, 'he')).toBe('טיול דיג ליום שלם');
    expect(tripFormatLabel({ kind: 'local' }, 'en')).toBe('Local fishing trip');
    const frozen = structuredClone(fx.state.offers.find(row => row.id === first.offerId));
    fx.run(owner, { type: 'prices.update', local: { firstMinor: 15000, siblingMinor: 10000 }, keys: { firstMinor: 31000, siblingMinor: 26000 } });
    expect(fx.state.offers.find(row => row.id === first.offerId)).toEqual(frozen);
  });
  it('rejects third-child extrapolation, another household identity and invalid price/time inputs', () => {
    const fx = scenario(3), dep = fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-13') }), before = structuredClone(fx.state);
    expect(() => fx.run(owner, { type: 'offer.prepare', departureId: dep.id, householdId: fx.parent.householdId, childIds: fx.state.households[0]!.children.map(child => child.id), ownerNote: '' })).toThrow();
    expect(fx.state).toEqual(before);
    expect(() => fx.run(owner, { type: 'offer.prepare', departureId: dep.id, householdId: fx.parent.householdId, childIds: [randomUUID()], ownerNote: '' })).toThrow();
    expect(() => fx.run(owner, { type: 'prices.update', local: { firstMinor: 10000, siblingMinor: 5000 }, keys: fx.state.prices.keys })).toThrow();
    expect(() => fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-20', { fishingEndAt: '2026-12-20T12:30:00Z' }) })).toThrow();
  });
  it('preserves approximate programme targets with a genuine5h55 fishing/8h05 actual itinerary', () => {
    const fx = scenario(), departure = fullDay('2026-12-13', { fishingEndAt: '2026-12-13T18:55:00Z', returnAt: '2026-12-13T20:05:00Z' });
    const saved = fx.run(owner, { type: 'departure.save', departure });
    fx.run(owner, { type: 'offer.prepare', departureId: saved.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' });
    expect(fx.state.offers[0]!.snapshot.catalogue).toMatchObject({ fishingMinutes: 360, overallMinutes: 480 });
    expect(fx.state.offers[0]!.snapshot.fishingEndAt).toBe(departure.fishingEndAt); expect(fx.state.offers[0]!.snapshot.returnAt).toBe(departure.returnAt);
  });
  it('confirms a paid historical draft at its frozen original terms while retaining new-quote and Sunday guards', () => {
    const fx = scenario(1), saved = fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-13') });
    fx.run(owner, { type: 'offer.prepare', departureId: saved.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' });
    // Serialized pre-catalogue fixture: genuine older itinerary and fare, with
    // no successor catalogue metadata. The engine must not reversion it.
    const legacy = structuredClone(fx.state), departure = legacy.departures[0]!, offer = legacy.offers[0]!;
    delete departure.catalogueId; delete departure.published; delete departure.venue; delete offer.snapshot.catalogue; delete offer.snapshot.venue;
    departure.fishingEndAt = offer.snapshot.fishingEndAt = '2026-12-13T15:30:00Z';
    departure.returnAt = offer.snapshot.returnAt = '2026-12-13T16:00:00Z';
    offer.children[0]!.amountMinor = 12345; offer.priceVersion = 1; fx.state = legacy;
    fx.run(owner, { type: 'delivery.record_sent', offerId: offer.id, sentAt: now.toISOString() });
    fx.run(fx.parent, { type: 'offer.accept', offerId: offer.id, quoteId: offer.quoteId, acceptedDate: offer.snapshot.date, pickupHubId: offer.snapshot.pickupHubId });
    fx.run(owner, { type: 'cash.record_received', offerId: offer.id, amountMinor: 12345, receiptReference: randomUUID() });
    const frozen = structuredClone(fx.state.offers[0]!);
    expect(() => fx.run(owner, { type: 'offer.prepare', departureId: saved.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' })).toThrow();
    const collision = structuredClone(fx.state.departures[0]!); collision.id = randomUUID(); collision.kind = 'keys'; collision.catalogueId = 'keys-v1';
    collision.ownerResourceId = 'different-owner-label'; collision.transport.vehicleId = 'different-vehicle';
    collision.departureAt = '2026-12-13T21:00:00Z'; collision.returnAt = '2026-12-14T02:00:00Z'; collision.fishingStartAt = '2026-12-13T22:00:00Z'; collision.fishingEndAt = '2026-12-14T01:00:00Z';
    fx.state.departures.push(collision); expect(() => fx.run(owner, { type: 'departure.confirm', departureId: saved.id })).toThrow(); fx.state.departures.pop();
    fx.run(owner, { type: 'departure.confirm', departureId: saved.id });
    expect(fx.state.departures[0]!.status).toBe('confirmed'); expect(fx.state.departures[0]!.catalogueId).toBeUndefined();
    expect(fx.state.offers[0]).toEqual(frozen); expect(departureCapacity(fx.state, saved.id!).paidChildren).toBe(1);
  });
  it('allows draft alternatives but rejects a second active Sunday across type/resource/time labels', () => {
    const fx = scenario(); fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-13') });
    const alternative = fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-13', { kind: 'keys', catalogueId: 'keys-v1', published: false, operationalReady: false }) });
    expect(() => fx.run(owner, { type: 'departure.publish', departureId: alternative.id, published: true })).toThrow();
    expect(() => fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-13', { kind: 'keys', catalogueId: 'keys-v1', ownerResourceId: 'renamed-owner', sonAttending: false,
      departureAt: '2026-12-13T21:00:00Z', returnAt: '2026-12-14T03:00:00Z', fishingStartAt: '2026-12-13T22:00:00Z', fishingEndAt: '2026-12-14T02:00:00Z', transport: { verified: true, totalSeats: 12, driverAdults: 1, otherAdults: 0, vehicleId: 'other-vehicle' } }) })).toThrow();
  });
  it('replaces the complete unheld draft when removing seasonal dates, venue and meeting choices', () => {
    const fx = scenario(1), saved = fx.run(owner, { type: 'departure.save', departure: fullDay('2027-06-14', { season: 'summer', configuredDate: '2027-06-14', venue: 'Old actual venue', published: false, operationalReady: false,
      meetingOptions: [{ id: 'old-dropoff', label: 'Old point', mode: 'dropoff', meetAt: '2027-06-14T13:00:00Z', collectAt: '2027-06-14T19:00:00Z' }] }) });
    const before = structuredClone(fx.state.departures[0]!);
    const ordinary = fullDay('2026-12-13'); delete ordinary.venue;
    fx.run(owner, { type: 'departure.save', departureId: saved.id, departure: ordinary });
    const updated = fx.state.departures[0]!;
    expect(updated).toMatchObject({ id: saved.id, revision: before.revision + 1, status: 'draft', attendance: before.attendance, published: true });
    expect(updated.season).toBeUndefined(); expect(updated.configuredDate).toBeUndefined(); expect(updated.venue).toBeUndefined(); expect(updated.meetingOptions).toBeUndefined();
    expect(() => fx.run(owner, { type: 'offer.prepare', departureId: saved.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' })).toThrow();
    fx.run(owner, { type: 'departure.save', departureId: saved.id, departure: fullDay('2026-12-13') });
    fx.run(owner, { type: 'offer.prepare', departureId: saved.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' });
    const frozen = structuredClone(fx.state.offers[0]!.snapshot);
    expect(() => fx.run(owner, { type: 'departure.save', departureId: saved.id, departure: fullDay('2026-12-20') })).toThrow();
    expect(fx.state.offers[0]!.snapshot).toEqual(frozen);
  });
  it.each(['local', 'keys'] as const)('keeps a blank-venue%s draft editable but refuses a new concrete offer', kind => {
    const fx = scenario(1), draft = fullDay('2026-12-13', { kind, catalogueId: kind === 'local' ? STANDARD_CATALOGUE_ID : 'keys-v1' }); delete draft.venue;
    const saved = fx.run(owner, { type: 'departure.save', departure: draft });
    expect(fx.state.departures[0]!.status).toBe('draft');
    expect(() => fx.run(owner, { type: 'offer.prepare', departureId: saved.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' })).toThrow();
    expect(fx.state.offers).toEqual([]);
  });
  it('requires an actual venue for successor payment and confirmation without rewriting its frozen quote', () => {
    const fx = scenario(1), saved = fx.run(owner, { type: 'departure.save', departure: fullDay('2026-12-13') });
    fx.run(owner, { type: 'offer.prepare', departureId: saved.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' });
    const offer = fx.state.offers[0]!;
    fx.run(owner, { type: 'delivery.record_sent', offerId: offer.id, sentAt: now.toISOString() });
    fx.run(fx.parent, { type: 'offer.accept', offerId: offer.id, quoteId: offer.quoteId, acceptedDate: offer.snapshot.date, pickupHubId: offer.snapshot.pickupHubId });
    expect(cardOrderPayable(fx.state.offers[0]!, now, fx.state)).toBe(true);
    delete fx.state.departures[0]!.venue;
    expect(cardOrderPayable(fx.state.offers[0]!, now, fx.state)).toBe(false);
    fx.run(owner, { type: 'cash.record_received', offerId: offer.id, amountMinor: 15000, receiptReference: randomUUID() });
    const frozen = structuredClone(fx.state.offers[0]!);
    expect(() => fx.run(owner, { type: 'departure.confirm', departureId: saved.id })).toThrow(); expect(fx.state.offers[0]).toEqual(frozen);
  });
  it('accepts only actually configured published weekday interests and retains withdrawal after unpublishing', () => {
    const fx = scenario(), childId = fx.state.households[0]!.children[0]!.id;
    const request = { type: 'availability.save', childId, selection: 'all', options: [{ date: '2027-06-14', kind: 'local', pickupAreas: [] }], note: '' };
    expect(() => fx.run(fx.parent, request)).toThrow();
    const dep = fx.run(owner, { type: 'departure.save', departure: fullDay('2027-06-14', { season: 'summer', configuredDate: '2027-06-14' }) });
    const saved = fx.run(fx.parent, request);
    fx.run(owner, { type: 'departure.publish', departureId: dep.id, published: false });
    fx.run(fx.parent, { type: 'availability.withdraw', requestId: saved.id });
    expect(fx.state.households[0]!.availability[0]!.status).toBe('withdrawn');
    expect(() => fx.run(owner, { type: 'departure.save', departure: fullDay('2027-06-15') })).toThrow();
  });
});

describe('V6 atomic week purchase and actual per-day value', () => {
  function weekFixture(count: 4 | 5 = 4) {
    const fx = scenario(), ids: string[] = [];
    for (let index = 0; index < count; index++) { const date = '2027-06-' + (14 + index); ids.push(fx.run(owner, { type: 'departure.save', departure: fullDay(date, { season: 'summer', configuredDate: date }) }).id!); }
    const prices = ids.map((departureId, index) => ({ departureId, firstMinor: 11000 + index * 100, secondMinor: 7000 + index * 100 }));
    const week = fx.run(owner, { type: 'week.save', week: { title: 'Explicit fixture week', startDate: '2027-06-14', componentCount: count, departureIds: ids, published: true, prices,
      terms: { cancellationBasis: 'actual_component_paid_value', creditTermsAcknowledged: true, note: 'Actual component allocation; existing24h credit terms' } } });
    return { ...fx, fx, ids, prices, week };
  }
  it('suppresses week sale and verified availability when any actual component venue is missing', () => {
    const { fx, week, ids } = weekFixture(); delete fx.state.departures.find(row => row.id === ids.at(-1))!.venue;
    const visible = publishedTripWeeks(fx.state, now, fx.state.households[0]);
    expect(visible).toHaveLength(1); expect(visible[0]).toMatchObject({ configured: false, available: false, remainingPayingPlaces: null, totalFirstMinor: null, totalSecondMinor: null });
    expect(visible[0]!.components.at(-1)!.remainingPayingPlaces).toBeNull();
    expect(() => fx.run(owner, { type: 'week.offer.prepare', weekId: week.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' })).toThrow();
    expect(fx.state.offers).toEqual([]);
  });
  it.each([4, 5] as const)('reserves all%d days, accepts all exact quotes, and uses one itemized hosted order with discounted component values', count => {
    const { fx, ids, prices, week } = weekFixture(count), children = fx.state.households[0]!.children.map(child => child.id);
    const prepared = fx.run(owner, { type: 'week.offer.prepare', weekId: week.id, householdId: fx.parent.householdId, childIds: children, ownerNote: '' });
    const bundle = fx.state.weekBundles![0]!, offers = bundle.componentOfferIds.map(id => fx.state.offers.find(offer => offer.id === id)!);
    expect(offers).toHaveLength(count); expect(ids.every(id => departureCapacity(fx.state, id).occupiedPayingChildren === 2)).toBe(true);
    const anchor = offers[0]!;
    expect(() => fx.run(fx.parent, { type: 'offer.accept', offerId: anchor.id, quoteId: anchor.quoteId, acceptedDate: anchor.snapshot.date, pickupHubId: anchor.snapshot.pickupHubId })).toThrow();
    fx.run(owner, { type: 'delivery.record_sent', offerId: anchor.id, sentAt: now.toISOString(), shortNoticeDeadline: undefined });
    expect(offers.map(offer => fx.state.offers.find(row => row.id === offer.id)!.deliveryState)).toEqual(Array(count).fill('sent'));
    fx.run(fx.parent, { type: 'week.accept', bundleId: bundle.id, quoteId: bundle.quoteId, components: offers.map(offer => ({ offerId: offer.id, quoteId: offer.quoteId, acceptedDate: offer.snapshot.date, pickupHubId: offer.snapshot.pickupHubId })) });
    const current = fx.state.offers.find(row => row.id === prepared.offerId)!; current.cardOrder = { id: randomUUID(), startedAt: now.toISOString(), emailBlind: 'a'.repeat(64) };
    const order = buildInvoiceOrder(fx.state, current, randomUUID(), 'synthetic@example.invalid');
    expect(order.lines).toHaveLength(count * 2); expect(order.lines.reduce((sum, line) => sum + line.amountMinor, 0)).toBe(prices.reduce((sum, price) => sum + price.firstMinor + price.secondMinor, 0));
    expect(dueMinor(fx.state, current)).toBe(order.lines.reduce((sum, line) => sum + line.amountMinor, 0));
  });
  it('restores only the actual discounted component allocation once after verified whole-week settlement', () => {
    const { fx, prices, week } = weekFixture(), children = fx.state.households[0]!.children.map(child => child.id);
    fx.run(owner, { type: 'week.offer.prepare', weekId: week.id, householdId: fx.parent.householdId, childIds: children, ownerNote: '' });
    const bundle = fx.state.weekBundles![0]!, offers = bundle.componentOfferIds.map(id => fx.state.offers.find(row => row.id === id)!);
    fx.run(owner, { type: 'delivery.record_sent', offerId: bundle.paymentOfferId, sentAt: now.toISOString() });
    fx.run(fx.parent, { type: 'week.accept', bundleId: bundle.id, quoteId: bundle.quoteId, components: offers.map(offer => ({ offerId: offer.id, quoteId: offer.quoteId, acceptedDate: offer.snapshot.date, pickupHubId: offer.snapshot.pickupHubId })) });
    const key = Buffer.alloc(32, 7), workspace = randomUUID(), email = 'synthetic@example.invalid', anchor = fx.state.offers.find(row => row.id === bundle.paymentOfferId)!;
    const total = dueMinor(fx.state, anchor), customerEmailBlind = blindEmail(email, key);
    anchor.cardOrder = { id: randomUUID(), startedAt: now.toISOString(), emailBlind: customerEmailBlind };
    anchor.invoice = { id: 'in_weekFixture', url: '', amountMinor: total, customerId: 'cus_weekFixture', customerEmailBlind, status: 'open', allPaymentsReconciled: false };
    const invoice: VerifiedTripInvoice = { id: 'in_weekFixture', object: 'invoice', livemode: false, currency: 'usd', customer: 'cus_weekFixture', customer_email: email, status: 'paid', collection_method: 'send_invoice', total, amount_due: total, amount_paid: total, amount_remaining: 0, amount_paid_off_stripe: 0, starting_balance: 0, hosted_invoice_url: null,
      metadata: { fishing_workspace_id: workspace, fishing_household_id: anchor.householdId, fishing_offer_id: anchor.id, fishing_quote_id: anchor.quoteId, fishing_order_id: anchor.cardOrder.id },
      payments: [{ id: 'inpay_weekFixture', object: 'invoice_payment', invoice: anchor.invoice.id, amount_paid: total, status: 'paid', currency: 'usd', livemode: false, payment: { type: 'payment_intent', payment_intent: 'pi_weekFixture' }, status_transitions: { paid_at: now.getTime() / 1000 } }] };
    expect(settlePurchaseInvoice(fx.state, anchor, invoice, workspace, key, { now, newId: randomUUID })).toBe(true);
    expect(settlePurchaseInvoice(fx.state, anchor, invoice, workspace, key, { now, newId: randomUUID })).toBe(false);
    expect(fx.state.receipts).toHaveLength(1); expect(fx.state.allocations).toHaveLength(8);
    const last = fx.state.offers.find(row => row.id === bundle.componentOfferIds.at(-1))!;
    fx.run(fx.parent, { type: 'booking.cancel', offerId: last.id, childIds: [children[0]], reason: 'parent' });
    fx.run(fx.parent, { type: 'booking.cancel', offerId: last.id, childIds: [children[0]], reason: 'parent' });
    expect(householdCreditMinor(fx.state, anchor.householdId)).toBe(prices.at(-1)!.firstMinor);
    expect(fx.state.creditLedger).toHaveLength(1); expect(fx.state.offers.find(row => row.id === last.id)!.children[0]!.amountMinor).toBe(prices.at(-1)!.firstMinor);
  });
  it('rejects an unpriced week and rolls back every hold if one component cannot fit', () => {
    const { fx, week, ids } = weekFixture();
    const selected = fx.state.weeks![0]!;
    const changed = fx.run(owner, { type: 'week.save', weekId: week.id, week: { title: selected.title, startDate: selected.startDate, componentCount: selected.componentCount, departureIds: selected.departureIds, published: selected.published, prices: null, terms: null } });
    expect(changed.id).toBe(week.id);
    expect(() => fx.run(owner, { type: 'week.offer.prepare', weekId: week.id, householdId: fx.parent.householdId, childIds: [fx.state.households[0]!.children[0]!.id], ownerNote: '' })).toThrow();
    const full = weekFixture(); const last = full.fx.state.departures.find(row => row.id === full.ids.at(-1))!; last.desiredChildLimit = 2; last.activityChildLimit = 2;
    const before = structuredClone(full.fx.state);
    expect(() => full.fx.run(owner, { type: 'week.offer.prepare', weekId: full.week.id, householdId: full.fx.parent.householdId, childIds: full.fx.state.households[0]!.children.map(child => child.id), ownerNote: '' })).toThrow();
    expect(full.fx.state).toEqual(before); expect(ids).toHaveLength(4);
  });
});
