import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { tripDatabase } from '../fixtures/individual-trips-database.ts';
import { IndividualTripsHttp } from '../../src/features/individual-trips/http.ts';
import { IndividualTripRegistrationService } from '../../src/features/individual-trips/registration-service.ts';
import { IdentitySessions } from '../../src/features/identity/session-adapter.ts';
import { IdentityAuthService } from '../../src/features/identity/auth-service.ts';
import { PostgresIdentityRateStore } from '../../src/features/identity/rate-store.ts';
import type { TripDepartureInput, TripState } from '../../src/features/individual-trips/contract.ts';
import type { Actor } from '../../src/features/identity/types.ts';

let f: Awaited<ReturnType<typeof tripDatabase>>, http: IndividualTripsHttp, token: string;
let day = '';
beforeAll(async () => {
  f = await tripDatabase(); token = f.parent.token;
  const sunday = f.clock.now(); sunday.setUTCDate(sunday.getUTCDate() + 14 - sunday.getUTCDay()); day = sunday.toISOString().slice(0, 10);
  http = new IndividualTripsHttp({ config: f.config, trips: f.trips,
    registration: new IndividualTripRegistrationService(f.store, f.config, f.clock),
    sessions: new IdentitySessions(f.store, f.config, f.clock), auth: new IdentityAuthService(f.store, f.config, f.clock),
    limits: new PostgresIdentityRateStore(f.store), capabilities: { stripeLookup: false, mailAdmission: false, ownerChat: false },
    ownerAction: async () => { throw Error('PROVIDER_EFFECT_NOT_ADMITTED'); },
  });
  await command(f.parent.actor, { type: 'household.create', profile: { guardianName: 'Synthetic parent', phone: '', pickupAreas: [], contactConsent: true, marketingConsent: false } }, true);
  const child = await command(f.parent.actor, { type: 'child.save', child: { name: 'Synthetic child', age: 10, mediaUse: false, ownsRod: false, fishingExperience: '' } });
  await command(f.parent.actor, { type: 'availability.save', childId: child.id, selection: 'all', options: [{ date: day, kind: 'local', pickupAreas: [] }], note: '' });
}, 25000);
afterAll(async () => { await f?.db.close(); });
async function command(actor: Actor, fields: Record<string, unknown>, enroll = false) {
  return f.trips.execute(actor, { operationId: randomUUID(), expectedRevision: enroll ? 0 : (await f.trips.read(actor)).revision, ...fields }, enroll);
}
function departure(override: Partial<TripDepartureInput> = {}): TripDepartureInput {
  return { kind: 'local', catalogueId: 'standard-full-day-v1', published: true, title: 'Synthetic published plan', venue: 'Synthetic freshwater lake, Boca Raton', desiredChildLimit: 10, activityChildLimit: 10,
    sonAttending: true, otherNonpayingChildren: [], transport: { verified: true, totalSeats: 12, driverAdults: 1, otherAdults: 0, vehicleId: 'owner-private-vehicle' },
    ownerResourceId: 'owner-private-resource', minimumPaid: 3, operationalReady: true, pickupHub: { id: 'boca', label: 'Boca Raton', permissionConfirmed: true },
    departureAt: day + 'T12:00:00Z', returnAt: day + 'T20:00:00Z', fishingStartAt: day + 'T13:00:00Z', fishingEndAt: day + 'T19:00:00Z', mediaGroup: 'no', equipment: 'Bait and rod use', water: 'Water', ...override };
}
async function wireGroup(id: string) {
  const response = await http.handle(new Request(f.origin + '/api/individual-trips', { headers: { Cookie: '__Host-ls-session=' + token } }));
  expect(response.status).toBe(200);
  const body = await response.json() as { data: { state: TripState } };
  const group = body.data.state.groupSummaries!.find(g => g.departureId === id)!;
  expect(group).toBeDefined(); return group;
}

it('serializes unverified group progress as null, retains actual native interest, and restores numeric verified inventory', async () => {
  const unknown = departure({ operationalReady: false, transport: { verified: false, totalSeats: 0, driverAdults: 0, otherAdults: 0, vehicleId: 'owner-private-vehicle' } });
  const saved = await command(f.owner.actor, { type: 'departure.save', departure: unknown });
  const keys = ['paidPlaces', 'minimumPaid', 'placesNeeded', 'remainingActivityPlaces', 'remainingTransportPlaces', 'remainingPlaces'] as const;
  const unverified = await wireGroup(saved.id!);
  expect(unverified).toMatchObject({ capacityVerified: false, offerable: false, interestedChildren: 1 });
  for (const key of keys) expect(unverified[key]).toBeNull();
  expect(JSON.stringify(unverified)).not.toMatch(/owner-private|guardian|householdId|childId|vehicleId/);
  // Both an otherwise-ready unverified vehicle and verified transport without
  // operational/site readiness remain interest only, rather than zero seats.
  for (const input of [departure({ transport: unknown.transport }), departure({ operationalReady: false }), departure({ pickupHub: { id: 'boca', label: 'Boca Raton', permissionConfirmed: false } })]) {
    await command(f.owner.actor, { type: 'departure.save', departureId: saved.id, departure: input });
    const group = await wireGroup(saved.id!); expect(group.capacityVerified).toBe(false); expect(group.interestedChildren).toBe(1);
    for (const key of keys) expect(group[key]).toBeNull();
  }
  await command(f.owner.actor, { type: 'departure.save', departureId: saved.id, departure: departure() });
  const verified = await wireGroup(saved.id!);
  expect(verified).toMatchObject({ capacityVerified: true, offerable: true, interestedChildren: 1, paidPlaces: 0, minimumPaid: 3, placesNeeded: 3, remainingActivityPlaces: 9, remainingTransportPlaces: 10, remainingPlaces: 9 });
  for (const key of keys) expect(typeof verified[key]).toBe('number');
});
