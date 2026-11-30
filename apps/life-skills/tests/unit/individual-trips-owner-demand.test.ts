import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { currentTripWhatsAppConsent, normalizeTripPhone, TRIP_WHATSAPP_CONSENT_VERSION, type TripActor, type TripCommand } from '../../src/features/individual-trips/contract.ts';
import { applyTripCommand, initialTripState } from '../../src/features/individual-trips/engine.ts';
import { drivingDraft, drivingDraftLink, matchingSundayDepartures, ownerDemandRows, ownerSundayDates, tripDate } from '../../src/features/individual-trips/owner-demand.ts';

function fixture() {
  let state = initialTripState(); const now = new Date('2026-11-29T16:00:00Z'), owner: TripActor = { accountId: randomUUID(), role: 'owner' };
  function run(actor: TripActor, fields: Record<string, unknown>) {
    const revision = actor.role === 'owner' ? state.revision : state.households.find(family => family.id === actor.householdId)?.revision ?? 0;
    const result = applyTripCommand(state, actor, { operationId: randomUUID(), expectedRevision: revision, ...fields } as TripCommand, { now, newId: randomUUID }); state = result.state; return result.reply;
  }
  function family(name: string) {
    const parent: TripActor = { accountId: randomUUID(), role: 'parent' };
    parent.householdId = run(parent, { type: 'household.create', profile: { guardianName: name, phone: '+13055550123', pickupAreas: ['Boca'], contactConsent: true, marketingConsent: true } }).householdId!;
    const childId = run(parent, { type: 'child.save', child: { name: name + ' child', age: 10, mediaUse: false, fishingExperience: 'Private experience', ownsRod: false } }).id!;
    return { parent, childId };
  }
  const a = family('Selected parent'), b = family('Other private parent');
  const request = () => run(a.parent, { type: 'availability.save', childId: a.childId, selection: 'any', options: [{ date: '2026-12-06', kind: 'local', pickupAreas: ['Boca'] }, { date: '2026-12-13', kind: 'local', pickupAreas: ['Hollywood'] }], note: 'Private request note' }).id!;
  const departure = () => run(owner, { type: 'departure.save', departure: { kind: 'local', title: 'Saved Sunday', venue: 'Synthetic freshwater lake, Boca Raton', desiredChildLimit: 10, activityChildLimit: 10, sonAttending: true, otherNonpayingChildren: [], transport: { verified: true, totalSeats: 15, driverAdults: 1, otherAdults: 1, vehicleId: 'Synthetic van' }, ownerResourceId: 'Synthetic guide', minimumPaid: 1, operationalReady: true, pickupHub: { id: 'boca', label: 'Proposed Boca hub', permissionConfirmed: true }, departureAt: '2026-12-06T15:00:00Z', returnAt: '2026-12-06T19:00:00Z', fishingStartAt: '2026-12-06T15:30:00Z', fishingEndAt: '2026-12-06T18:30:00Z', mediaGroup: 'no', equipment: 'Loaner rods', water: 'Water' } }).id!;
  return { get state() { return state; }, owner, a, b, run, request, departure };
}

describe('owner selected-Sunday demand and actual capacity', () => {
  it('matches the New York Sunday even when the stored UTC instant is already Monday', () => expect(tripDate('2026-12-07T02:00:00Z')).toBe('2026-12-06'));
  it('shows exact parent/child/pickup identities, deduplicates repeated requests and invents no departure', () => {
    const f = fixture(); f.request(); f.request();
    const rows = ownerDemandRows(f.state, '2026-12-06', 'local');
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ childId: f.a.childId, guardianName: 'Selected parent', pickupAreas: ['Boca'], selections: ['any'], activeInterest: true, offers: [] });
    expect(ownerSundayDates(f.state)).toEqual(['2026-12-06', '2026-12-13']); expect(matchingSundayDepartures(f.state, '2026-12-06', 'local')).toEqual([]);
    expect(ownerDemandRows(f.state, '2026-12-06', 'keys')).toEqual([]); expect(ownerSundayDates(initialTripState())).toEqual([]);
  });
  it('keeps free interest, held/paid child places, nonpaying roster and physical vehicle seats distinct', () => {
    const f = fixture(); f.request(); const departureId = f.departure();
    const offerId = f.run(f.owner, { type: 'offer.prepare', departureId, householdId: f.a.parent.householdId, childIds: [f.a.childId], ownerNote: 'Private owner note' }).offerId!;
    let capacity = matchingSundayDepartures(f.state, '2026-12-06', 'local')[0]!.capacity;
    expect(capacity).toMatchObject({ maximumPayingChildren: 9, heldPayingChildren: 1, paidChildren: 0, nonpayingChildren: 1, availablePayingChildren: 8 });
    expect(ownerDemandRows(f.state, '2026-12-06', 'local')[0]!.offers).toEqual([{ departureId, paid: false }]);
    f.run(f.owner, { type: 'delivery.record_sent', offerId, sentAt: '2026-11-29T16:00:00Z' }); const offer = f.state.offers[0]!;
    f.run(f.a.parent, { type: 'offer.accept', offerId, quoteId: offer.quoteId, acceptedDate: offer.snapshot.date, pickupHubId: offer.snapshot.pickupHubId });
    f.run(f.owner, { type: 'cash.record_received', offerId, amountMinor: 15000, receiptReference: 'synthetic_actual_receipt' });
    capacity = matchingSundayDepartures(f.state, '2026-12-06', 'local')[0]!.capacity;
    expect(capacity).toMatchObject({ paidChildren: 1, heldPayingChildren: 0, occupiedPayingChildren: 1, nonpayingChildren: 1 });
    expect(ownerDemandRows(f.state, '2026-12-06', 'local')[0]!.offers[0]!.paid).toBe(true);
    expect(ownerDemandRows(f.state, '2026-12-13', 'local')[0]!.activeInterest).toBe(false);
    expect(f.state.departures[0]!.transport.totalSeats).toBe(15);
  });
  it('removes withdrawn interests without pretending they cancel a separately held place', () => {
    const f = fixture(), requestId = f.request(), departureId = f.departure();
    f.run(f.owner, { type: 'offer.prepare', departureId, householdId: f.a.parent.householdId, childIds: [f.a.childId], ownerNote: '' });
    f.run(f.a.parent, { type: 'availability.withdraw', requestId });
    expect(ownerDemandRows(f.state, '2026-12-06', 'local')).toEqual([]); expect(matchingSundayDepartures(f.state, '2026-12-06', 'local')[0]!.capacity.heldPayingChildren).toBe(1);
  });
});

describe('individual optional driving drafts', () => {
  it.each(['en', 'he'] as const)('previews only the selected parent’s children in %s and changes no saved record', locale => {
    const f = fixture(); f.request(); f.run(f.b.parent, { type: 'availability.save', childId: f.b.childId, selection: 'all', options: [{ date: '2026-12-06', kind: 'local', pickupAreas: ['Secret other pickup'] }], note: 'Secret other note' });
    const before = structuredClone(f.state), text = drivingDraft(f.state, { date: '2026-12-06', kind: 'local', householdId: f.a.parent.householdId!, meetup: 'Proposed Boca hub', locale });
    expect(text).toContain('Selected parent child'); expect(text).not.toContain('Other private'); expect(text).not.toContain('Secret other'); expect(text).not.toContain('+1305'); expect(text).not.toContain('Private request note'); expect(f.state).toEqual(before);
    expect(drivingDraft(f.state, { date: '2026-12-06', kind: 'local', householdId: f.b.parent.householdId!, meetup: '', locale })).toBeNull();
  });
  it('keeps old/marketing-only/missing evidence preview-only and binds an allowed draft to the exact current number', () => {
    const f = fixture(); f.request(); const id = f.a.parent.householdId!, text = drivingDraft(f.state, { date: '2026-12-06', kind: 'local', householdId: id, meetup: 'Boca hub', locale: 'en' });
    const contact = { householdId: id, eligibleParent: true, phoneE164: '+13055550123', whatsappAllowed: true };
    expect(drivingDraftLink(f.state, [contact], id, text)).toBeNull(); expect(drivingDraftLink(f.state, undefined, id, text)).toBeNull();
    const family = f.state.households[0]!; f.run(f.a.parent, { type: 'household.update', profile: family.profile, tripWhatsAppOptIn: true });
    const link = new URL(drivingDraftLink(f.state, [contact], id, text)!); expect(link.origin).toBe('https://wa.me'); expect(link.pathname).toBe('/13055550123'); expect(link.searchParams.get('text')).toBe(text);
    expect(drivingDraftLink(f.state, [{ ...contact, eligibleParent: false }], id, text)).toBeNull();
    expect(drivingDraftLink(f.state, [{ ...contact, phoneE164: '+13055559999' }], id, text)).toBeNull();
    f.run(f.a.parent, { type: 'household.update', profile: { ...family.profile, phone: '+13055559999' } }); expect(currentTripWhatsAppConsent(f.state.households[0]!)).toBe(false);
  });
});

describe('number-specific parent confirmation', () => {
  it.each([['(305) 555-0123', '+13055550123'], ['+972 50 123 4567', '+972501234567'], ['', null], ['305-555-0123 ext2', null], ['https://wa.me/13055550123', null]] as const)('normalizes supplied %s without a directory lookup', (input, expected) => expect(normalizeTripPhone(input)).toBe(expected));
  it('stores the native parent/version/time and revokes on general contact withdrawal or explicit opt-out', () => {
    const f = fixture(), family = f.state.households[0]!;
    expect(family.tripWhatsAppConsent).toBeUndefined(); f.run(f.a.parent, { type: 'household.update', profile: family.profile, tripWhatsAppOptIn: true });
    expect(f.state.households[0]!.tripWhatsAppConsent).toEqual({ version: TRIP_WHATSAPP_CONSENT_VERSION, accountId: f.a.parent.accountId, phoneE164: '+13055550123', confirmedAt: '2026-11-29T16:00:00.000Z' });
    f.run(f.a.parent, { type: 'household.update', profile: family.profile, tripWhatsAppOptIn: false }); expect(f.state.households[0]!.tripWhatsAppConsent).toBeUndefined();
    f.run(f.a.parent, { type: 'household.update', profile: family.profile, tripWhatsAppOptIn: true }); f.run(f.a.parent, { type: 'household.update', profile: { ...family.profile, contactConsent: false } }); expect(f.state.households[0]!.tripWhatsAppConsent).toBeUndefined();
  });
});
