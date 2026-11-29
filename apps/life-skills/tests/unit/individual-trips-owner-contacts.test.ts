import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { tripDatabase } from '../fixtures/individual-trips-database.ts';
import { IndividualTripStore } from '../../src/features/individual-trips/store.ts';
import { IndividualTripRegistrationService } from '../../src/features/individual-trips/registration-service.ts';
import { IndividualTripsHttp } from '../../src/features/individual-trips/http.ts';
import { IdentityAuthService } from '../../src/features/identity/auth-service.ts';
import { IdentitySessions } from '../../src/features/identity/session-adapter.ts';
import { PostgresIdentityRateStore } from '../../src/features/identity/rate-store.ts';
import { TRIP_WHATSAPP_CONSENT_VERSION } from '../../src/features/individual-trips/contract.ts';

let f: Awaited<ReturnType<typeof tripDatabase>>, parent: Awaited<ReturnType<Awaited<ReturnType<typeof tripDatabase>>['account']>>, owner: typeof parent;
const network = vi.fn(async () => { throw Error('NO_PROVIDER_OR_MESSAGE_NETWORK_ADMITTED'); });
const store = () => new IndividualTripStore(f.store, f.config, { ...f.tripConfig, ownerAccountId: owner.actor.id }, f.clock);
const profile = { guardianName: 'Synthetic consenting parent', phone: '(305) 555-0123', pickupAreas: ['Boca'], contactConsent: true, marketingConsent: true };
const run = async (fields: Record<string, unknown>) => store().execute(parent.actor, { operationId: randomUUID(), expectedRevision: (await store().read(parent.actor)).revision, ...fields });
async function enroll() { return store().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile }, true); }
beforeAll(async () => { vi.stubGlobal('fetch', network); f = await tripDatabase(); }, 25000);
beforeEach(async () => { await f.db.exec('TRUNCATE ls_identity.workspaces CASCADE'); await f.db.query('INSERT INTO ls_identity.workspaces(id) VALUES($1)', [f.workspace]); f.time.now = new Date(Date.now()); parent = await f.account(); owner = await f.account('practitioner'); });
afterAll(async () => { try { expect(network).not.toHaveBeenCalled(); await f?.db.close(); } finally { vi.unstubAllGlobals(); } });

describe('native owner-only contact eligibility and optional WhatsApp confirmation', () => {
  it('keeps legacy contact/marketing choices preview-only, then records explicit native parent confirmation', async () => {
    const created = await enroll();
    expect((await store().ownerWorkspace(owner.actor)).contacts).toEqual([{ householdId: created.householdId, eligibleParent: true, phoneE164: '+13055550123', whatsappAllowed: false }]);
    await run({ type: 'household.update', profile, tripWhatsAppOptIn: true });
    const native = await store().read(parent.actor);
    expect(native.households[0]!.tripWhatsAppConsent).toEqual({ version: TRIP_WHATSAPP_CONSENT_VERSION, accountId: parent.actor.id, phoneE164: '+13055550123', confirmedAt: f.clock.now().toISOString() });
    expect((await store().ownerWorkspace(owner.actor)).contacts[0]!.whatsappAllowed).toBe(true);
    expect(await store().read(parent.actor)).toEqual(native); // Projection reads do not record a send or alter the family.
  });
  it('clears old number evidence on a phone change and on contact or channel withdrawal', async () => {
    await enroll(); await run({ type: 'household.update', profile, tripWhatsAppOptIn: true });
    const changed = { ...profile, phone: '+13055559999' }; await run({ type: 'household.update', profile: changed });
    expect((await store().ownerWorkspace(owner.actor)).contacts[0]).toMatchObject({ phoneE164: '+13055559999', whatsappAllowed: false });
    await run({ type: 'household.update', profile: changed, tripWhatsAppOptIn: true }); await run({ type: 'household.update', profile: changed, tripWhatsAppOptIn: false });
    expect((await store().read(parent.actor)).households[0]!.tripWhatsAppConsent).toBeUndefined();
    await run({ type: 'household.update', profile: changed, tripWhatsAppOptIn: true }); await run({ type: 'household.update', profile: { ...changed, contactConsent: false } });
    expect((await store().ownerWorkspace(owner.actor)).contacts[0]).toMatchObject({ phoneE164: null, whatsappAllowed: false });
  });
  it('requires an actual supplied number and general service consent for confirmation', async () => {
    await enroll(); const before = await store().read(parent.actor);
    for (const fields of [{ ...profile, phone: '' }, { ...profile, phone: 'Not supplied' }, { ...profile, contactConsent: false }]) await expect(run({ type: 'household.update', profile: fields, tripWhatsAppOptIn: true })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await store().read(parent.actor)).toEqual(before);
  });
  it.each(['membership', 'account', 'unverified', 'role'] as const)('rechecks native %s eligibility instead of trusting saved contact evidence', async kind => {
    await enroll(); await run({ type: 'household.update', profile, tripWhatsAppOptIn: true });
    if (kind === 'membership') await f.db.query("UPDATE ls_individual_trips.memberships SET state='revoked',revoked_at=$2 WHERE account_id=$1", [parent.actor.id, f.clock.now()]);
    if (kind === 'account') await f.db.query("UPDATE ls_identity.accounts SET state='revoked' WHERE id=$1", [parent.actor.id]);
    if (kind === 'unverified') await f.db.query("UPDATE ls_identity.accounts SET state='invited',email_verified_at=NULL,password_hash=NULL WHERE id=$1", [parent.actor.id]);
    if (kind === 'role') await f.db.query("UPDATE ls_identity.accounts SET role='adult_client' WHERE id=$1", [parent.actor.id]);
    expect((await store().ownerWorkspace(owner.actor)).contacts[0]).toMatchObject({ eligibleParent: false, phoneE164: null, whatsappAllowed: false });
  });
  it('serves contact projection only through fresh owner access and leaves parent GET private', async () => {
    await enroll(); await run({ type: 'household.update', profile, tripWhatsAppOptIn: true });
    const trips = store(), sessions = new IdentitySessions(f.store, f.config, f.clock), http = new IndividualTripsHttp({ config: f.config, trips, sessions, auth: new IdentityAuthService(f.store, f.config, f.clock), registration: new IndividualTripRegistrationService(f.store, f.config, f.clock), limits: new PostgresIdentityRateStore(f.store), capabilities: { stripeLookup: false, mailAdmission: false, ownerChat: false }, ownerAction: async () => { throw Error('NO_PROVIDER_ACTION_ADMITTED'); } });
    const get = (token: string) => http.handle(new Request(f.origin + '/api/individual-trips', { headers: { Cookie: '__Host-ls-session=' + token } }));
    const parentBody = await (await get(parent.token)).json(); expect(parentBody.data.contacts).toBeUndefined();
    const ownerBody = await (await get(owner.token)).json(); expect(ownerBody.data.contacts[0].whatsappAllowed).toBe(true); expect(ownerBody.data.state.revision).toBe((await trips.read(owner.actor)).revision);
    await expect(trips.ownerWorkspace(parent.actor)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await f.db.query('UPDATE ls_identity.sessions SET revoked_at=$2 WHERE account_id=$1', [owner.actor.id, f.clock.now()]);
    await expect(trips.ownerWorkspace(owner.actor)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});

describe('current9–17 request and verified claim boundaries', () => {
  it.each([8, 9, 15, 16, 17, 18])('validates age%i before saving, then at actual native claim', async age => {
    const clientId = randomUUID(), saved = { operationId: randomUUID(), email: parent.email, displayName: profile.guardianName, locale: 'en' as const, adultConfirmed: true as const, intake: { profile, children: [{ clientId, name: 'Synthetic boundary child', age, mediaUse: false, fishingExperience: '', ownsRod: false }], availability: [{ childClientId: clientId, selection: 'any' as const, options: [{ date: '2026-12-06', kind: 'local' as const, pickupAreas: ['Boca'] }], note: '' }] } };
    const registration = new IndividualTripRegistrationService(f.store, f.config, f.clock);
    if (age < 9 || age > 17) { await expect(registration.register(saved, randomUUID())).rejects.toMatchObject({ code: 'INVALID_REQUEST' }); return; }
    await registration.register(saved, randomUUID()); await store().claimIntake(parent.actor, { operationId: saved.operationId, expectedRevision: 0, adultConfirmed: true, childMapping: { [clientId]: null } });
    const state = await store().read(parent.actor); expect(state.households[0]!.children[0]!.age).toBe(age); expect(state.households[0]!.availability).toHaveLength(1); expect(state.households[0]!.tripWhatsAppConsent).toBeUndefined();
  });
});
