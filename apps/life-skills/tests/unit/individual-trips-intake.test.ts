import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { tripDatabase } from '../fixtures/individual-trips-database.ts';
import { IdentityAuthService } from '../../src/features/identity/auth-service.ts';
import { IdentitySessions } from '../../src/features/identity/session-adapter.ts';
import { issueAuthToken } from '../../src/features/identity/auth-mail.ts';
import { pruneAuthEphemera } from '../../src/providers/email/dispatch.ts';
import { accountById } from '../../src/features/identity/data.ts';
import { blindEmail, seal, unseal } from '../../src/features/identity/crypto.ts';
import { IndividualTripRegistrationService, INDIVIDUAL_TRIP_REGISTRATION_VERSION } from '../../src/features/individual-trips/registration-service.ts';
import { IndividualTripStore } from '../../src/features/individual-trips/store.ts';
import { INDIVIDUAL_TRIP_INTAKE_VERSION, type IndividualTripIntake } from '../../src/features/individual-trips/intake-contract.ts';

let f: Awaited<ReturnType<typeof tripDatabase>>, parent: Awaited<ReturnType<Awaited<ReturnType<typeof tripDatabase>>['account']>>;
const network = vi.fn(async () => { throw Error('NO_EXTERNAL_NETWORK_ADMITTED'); });
const trips = () => new IndividualTripStore(f.store, f.config, f.tripConfig, f.clock);
const registration = () => new IndividualTripRegistrationService(f.store, f.config, f.clock);
const profile = (guardianName = 'Synthetic intake parent') => ({ guardianName, phone: '+13055550123', pickupAreas: ['Boca'], contactConsent: true, marketingConsent: false });
function intake(): IndividualTripIntake {
  const clientId = randomUUID();
  return { profile: profile(), children: [{ clientId, name: 'Synthetic intake child', age: 10, mediaUse: false, fishingExperience: 'Beginner', ownsRod: false }], availability: [{ childClientId: clientId, selection: 'any', options: [{ date: '2026-11-29', kind: 'local', pickupAreas: ['Boca'] }], note: 'Immutable Sunday preference' }] };
}
const input = (email = parent.email) => ({ operationId: randomUUID(), email, displayName: 'Synthetic native parent', locale: 'en' as const, adultConfirmed: true as const, intake: intake() });
const claim = (saved: ReturnType<typeof input>, expectedRevision = 0) => ({ operationId: saved.operationId, expectedRevision, adultConfirmed: true as const, childMapping: Object.fromEntries(saved.intake.children.map(child => [child.clientId, null])) as Record<string, string | null> });
async function rows<T extends object = Record<string, unknown>>(sql: string, values: readonly unknown[] = []) { return (await f.db.query<T>(sql, [...values])).rows; }
async function count(table: string) { return (await rows<{ n: number }>('SELECT count(*)::integer AS n FROM ' + table))[0]!.n; }
function advance(ms = 61_000) { f.time.now = new Date(f.clock.now().getTime() + ms); }
async function pendingAccount(saved: ReturnType<typeof input>) {
  const row = (await rows<{ id: string; accountId: string; payload: string }>(`SELECT m.id,m.account_id AS "accountId",m.payload_ciphertext AS payload
    FROM ls_individual_trips.registration_receipts r JOIN ls_identity.auth_mail_outbox m ON m.id=r.outbox_id WHERE r.operation_id=$1`, [saved.operationId]))[0]!;
  return { ...row, token: (JSON.parse(unseal(row.payload, `auth-mail:${f.workspace}:${row.id}`, f.config.keyring)) as { token: string }).token };
}
async function activated(saved: ReturnType<typeof input>) {
  const invited = await pendingAccount(saved), auth = new IdentityAuthService(f.store, f.config, f.clock), password = 'Synthetic fishing password 2026!';
  await auth.consumePasswordToken('invite', invited.token, password, randomUUID());
  const preauth = await auth.preauth(), login = await auth.login(saved.email, password, preauth.token, randomUUID());
  return { actor: await new IdentitySessions(f.store, f.config, f.clock).actor(login.token), invited };
}

beforeAll(async () => {
  vi.stubGlobal('fetch', network); f = await tripDatabase();
  expect((await readFile(new URL('../../migrations/0154_ls_individual_fishing_intakes.sql', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')).toBe((await readFile(new URL('../../src/features/individual-trips/intake-schema.sql', import.meta.url), 'utf8')).replace(/\r\n/g, '\n'));
}, 25000);
beforeEach(async () => {
  await f.db.exec('TRUNCATE ls_identity.workspaces CASCADE');
  await f.db.query('INSERT INTO ls_identity.workspaces(id) VALUES($1)', [f.workspace]);
  f.time.now = new Date(Date.now()); parent = await f.account();
});
afterAll(async () => { try { expect(network).not.toHaveBeenCalled(); await f?.db.close(); } finally { vi.unstubAllGlobals(); } });

describe('encrypted form-first intake and explicit native claim', () => {
  it('saves encrypted immutable input before activation and keeps legacy digest/replay unchanged', async () => {
    const saved = input(), requestId = randomUUID(); await registration().register(saved, requestId);
    expect(await registration().register(saved, randomUUID())).toEqual({ accepted: true });
    expect(await count('ls_individual_trips.pending_intakes')).toBe(1); expect(await count('ls_individual_trips.memberships')).toBe(0);
    const stored = (await rows<{ payload: string }>('SELECT payload_ciphertext AS payload FROM ls_individual_trips.pending_intakes'))[0]!;
    expect(stored.payload).not.toContain('Synthetic'); expect(stored.payload).not.toContain('2026-11-29');
    expect(JSON.parse(unseal(stored.payload, `trip-intake:${f.workspace}:${parent.actor.id}:${saved.operationId}:${INDIVIDUAL_TRIP_INTAKE_VERSION}`, f.config.keyring))).toEqual(saved.intake);
    await expect(registration().register({ ...saved, intake: { ...saved.intake, profile: profile('Changed payload') } }, randomUUID())).rejects.toMatchObject({ code: 'CONFLICT' });
    const { intake: omitted, ...legacy } = input(); void omitted; await registration().register(legacy, randomUUID());
    const receipt = (await rows<{ digest: string }>('SELECT request_digest AS digest FROM ls_individual_trips.registration_receipts WHERE operation_id=$1', [legacy.operationId]))[0]!;
    expect(receipt.digest).toBe(createHmac('sha256', f.config.lookupKey).update(JSON.stringify([INDIVIDUAL_TRIP_REGISTRATION_VERSION, f.workspace, legacy.email, legacy.displayName, legacy.locale, legacy.adultConfirmed])).digest('hex'));
    expect(await count('ls_identity.reset_requests')).toBe(0);
  });
  it.each(['date', 'duplicate', 'reference', 'young', 'older'] as const)('rejects invalid %s before identity/outbox writes', async kind => {
    const saved = input(`synthetic-${randomUUID()}@example.invalid`);
    if (kind === 'date') saved.intake.availability[0]!.options[0]!.date = '2026-11-30';
    if (kind === 'duplicate') saved.intake.availability[0]!.options.push({ ...saved.intake.availability[0]!.options[0]! });
    if (kind === 'reference') saved.intake.availability[0]!.childClientId = randomUUID();
    if (kind === 'young') saved.intake.children[0]!.age = 8;
    if (kind === 'older') saved.intake.children[0]!.age = 18;
    await expect(registration().register(saved, randomUUID())).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await count('ls_identity.accounts')).toBe(1); expect(await count('ls_identity.auth_mail_outbox')).toBe(0); expect(await count('ls_individual_trips.registration_receipts')).toBe(0);
  });
  it('bounds the whole input to16KiB and permits sibling profiles without date selections', async () => {
    const saved = input(); saved.intake.availability = [];
    saved.intake.children = Array.from({ length: 9 }, (_, index) => ({ ...saved.intake.children[0]!, clientId: randomUUID(), age: index % 2 ? 8 : 17, fishingExperience: 'x'.repeat(2000) }));
    await expect(registration().register(saved, randomUUID())).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    saved.intake.children = saved.intake.children.slice(0, 2); await registration().register(saved, randomUUID());
    expect((await trips().pendingIntakes(parent.actor)).drafts[0]!.intake.children.map(row => row.age)).toEqual([17, 8]);
    await trips().claimIntake(parent.actor, claim(saved));
    expect((await trips().read(parent.actor)).households[0]!.children.map(row => row.age)).toEqual([17, 8]);
  });
  it('restores through activation and ordinary fresh login, then atomically claims a delayed past-date form once', async () => {
    const saved = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(saved, randomUUID());
    expect(await trips().hasFishingFamilyEntry(parent.actor)).toBe(false);
    expect(await count('ls_individual_trips.memberships')).toBe(0); advance(86400_000 * 2);
    await pruneAuthEphemera(f.store, f.config, f.clock);
    // Recovery after invitation expiry is explicit and leaves the saved form intact.
    await registration().resend({ operationId: randomUUID(), email: saved.email, locale: 'en' }, randomUUID());
    const latest = (await rows<{ id: string; payload: string }>("SELECT id,payload_ciphertext AS payload FROM ls_identity.auth_mail_outbox WHERE state='queued' ORDER BY created_at DESC"))[0]!;
    const token = (JSON.parse(unseal(latest.payload, `auth-mail:${f.workspace}:${latest.id}`, f.config.keyring)) as { token: string }).token;
    const auth = new IdentityAuthService(f.store, f.config, f.clock), password = 'Synthetic restored password 2026!';
    await auth.consumePasswordToken('invite', token, password, randomUUID());
    const preauth = await auth.preauth(), login = await auth.login(saved.email, password, preauth.token, randomUUID()), actor = await new IdentitySessions(f.store, f.config, f.clock).actor(login.token);
    await expect(trips().hasFishingFamilyEntry(parent.actor)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
    expect(await trips().hasFishingFamilyEntry(actor)).toBe(true);
    const before = await trips().pendingIntakes(actor); expect(before).toEqual({ drafts: [{ operationId: saved.operationId, intake: saved.intake }], revision: 0 });
    expect(await count('ls_individual_trips.state')).toBe(0);
    const request = claim(saved), first = await trips().claimIntake(actor, request);
    expect(await trips().claimIntake(actor, request)).toEqual({ ...first, replayed: true });
    await expect(trips().claimIntake(actor, { ...request, childMapping: { [saved.intake.children[0]!.clientId]: randomUUID() } })).rejects.toMatchObject({ code: 'CONFLICT' });
    const reloaded = await trips().read(actor); expect(reloaded.households[0]!.profile).toEqual(saved.intake.profile); expect(reloaded.households[0]!.children).toHaveLength(1);
    expect(reloaded.households[0]!.availability[0]!.options).toEqual(saved.intake.availability[0]!.options); expect(reloaded.households[0]!.availability[0]!.childId).toBe(reloaded.households[0]!.children[0]!.id);
    expect(await trips().hasFishingFamilyEntry(actor)).toBe(true);
    expect((await trips().pendingIntakes(actor)).drafts).toEqual([]); expect(await count('ls_individual_trips.operations')).toBe(1);
    expect(reloaded.offers).toEqual([]); expect(reloaded.receipts).toEqual([]); expect(await count('ls_cases.family_members')).toBe(0);
  });
  it('keeps existing profiles/cases unchanged and uses explicit owned-child mapping only for new requests', async () => {
    const familyId = randomUUID();
    await f.db.query('INSERT INTO ls_cases.families(id,workspace_id,label_ciphertext,created_at) VALUES($1,$2,$3,$4)', [familyId, f.workspace, 'synthetic existing administrative family', f.clock.now()]);
    await f.db.query("INSERT INTO ls_cases.family_members(workspace_id,family_id,person_id,role) VALUES($1,$2,$3,'parent')", [f.workspace, familyId, parent.actor.personId]);
    const created = await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile('Existing guardian') }, true);
    const child = await trips().execute(parent.actor, { type: 'child.save', operationId: randomUUID(), expectedRevision: created.revision, child: { name: 'Existing native child', age: 12, mediaUse: false, fishingExperience: 'Existing notes', ownsRod: true } });
    const before = await trips().read(parent.actor), saved = input(); await registration().register(saved, randomUUID());
    expect(await trips().read(parent.actor)).toEqual(before); expect(await count('ls_identity.auth_mail_outbox')).toBe(0); expect(await count('ls_identity.reset_requests')).toBe(1);
    await trips().claimIntake(parent.actor, { ...claim(saved, child.revision), childMapping: { [saved.intake.children[0]!.clientId]: child.id! } });
    const after = await trips().read(parent.actor); expect(after.households[0]!.profile).toEqual(before.households[0]!.profile); expect(after.households[0]!.children).toEqual(before.households[0]!.children);
    expect(after.households[0]!.availability[0]!.childId).toBe(child.id); expect(await count('ls_individual_trips.memberships')).toBe(1);
    expect(after.households[0]!.id).not.toBe(familyId); expect(await count('ls_cases.family_members')).toBe(1); expect(await count('ls_cases.cases')).toBe(0); expect(await count('ls_cases.audience_accounts')).toBe(0);
  });
  it('uses exact account ownership after email changes and never matches child names automatically', async () => {
    const saved = input(); await registration().register(saved, randomUUID());
    const other = await f.account();
    // Public email/name strings are not a restore lookup. Even the same name
    // belongs only to the exact bound account, despite a later email change.
    await f.db.query('UPDATE ls_identity.people SET profile_ciphertext=$2 WHERE id=$1', [other.actor.personId, seal(JSON.stringify({ displayName: saved.displayName }), `person:${f.workspace}:${other.actor.personId}`, f.config.keyring)]);
    expect((await trips().pendingIntakes(other.actor)).drafts).toEqual([]);
    const changedEmail = `synthetic-changed-${randomUUID()}@example.invalid`;
    await f.db.query('UPDATE ls_identity.accounts SET email_blind=$2,email_ciphertext=$3 WHERE id=$1', [parent.actor.id, blindEmail(changedEmail, f.config.lookupKey), seal(changedEmail, `email:${f.workspace}:${parent.actor.id}`, f.config.keyring)]);
    expect((await trips().pendingIntakes(parent.actor)).drafts[0]!.operationId).toBe(saved.operationId);
    const created = await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile('Kept existing profile') }, true);
    const original = await trips().execute(parent.actor, { type: 'child.save', operationId: randomUUID(), expectedRevision: created.revision, child: { name: saved.intake.children[0]!.name, age: 14, mediaUse: false, fishingExperience: 'Kept existing child', ownsRod: true } });
    await trips().claimIntake(parent.actor, claim(saved, original.revision));
    const children = (await trips().read(parent.actor)).households[0]!.children;
    expect(children).toHaveLength(2); expect(children[0]!.id).toBe(original.id); expect(children[1]!.id).not.toBe(original.id); expect(children[0]!.fishingExperience).toBe('Kept existing child');
  });
  it('denies foreign mappings and stale revisions without partially adding children or requests', async () => {
    const saved = input(); await registration().register(saved, randomUUID());
    await expect(trips().claimIntake(parent.actor, { ...claim(saved), childMapping: { [saved.intake.children[0]!.clientId]: randomUUID() } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(trips().claimIntake(parent.actor, claim(saved, 1))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await count('ls_individual_trips.memberships')).toBe(0); expect(await count('ls_individual_trips.operations')).toBe(0);
  });
  it.each(['other', 'workspace', 'session', 'unverified', 'membership', 'account'] as const)('does not restore through %s scope or revocation', async kind => {
    const saved = input(); await registration().register(saved, randomUUID()); let actor = parent.actor;
    if (kind === 'other') actor = (await f.account()).actor;
    if (kind === 'workspace') actor = { ...actor, workspaceId: randomUUID() as typeof actor.workspaceId };
    if (kind === 'session') await f.db.query('UPDATE ls_identity.sessions SET revoked_at=$2 WHERE account_id=$1', [actor.id, f.clock.now()]);
    if (kind === 'unverified') await f.db.query("UPDATE ls_identity.accounts SET state='invited',email_verified_at=NULL,password_hash=NULL WHERE id=$1", [actor.id]);
    if (kind === 'membership') { const created = await trips().execute(actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true); void created; await f.db.query("UPDATE ls_individual_trips.memberships SET state='revoked',revoked_at=$2 WHERE account_id=$1", [actor.id, f.clock.now()]); }
    if (kind === 'account') await f.db.query("UPDATE ls_identity.accounts SET state='revoked' WHERE id=$1", [actor.id]);
    if (kind === 'other') expect((await trips().pendingIntakes(actor)).drafts).toEqual([]); else await expect(trips().pendingIntakes(actor)).rejects.toBeDefined();
    await expect(trips().claimIntake(actor, claim(saved))).rejects.toBeDefined();
    expect((await rows('SELECT claimed_at FROM ls_individual_trips.pending_intakes'))[0]).toMatchObject({ claimed_at: null });
  });
  it('rolls back identity/invite/receipt when the pending-form write fails', async () => {
    await f.db.exec('ALTER TABLE ls_individual_trips.pending_intakes RENAME TO synthetic_held_intakes');
    try { await expect(registration().register(input(`synthetic-${randomUUID()}@example.invalid`), randomUUID())).rejects.toBeDefined(); }
    finally { await f.db.exec('ALTER TABLE ls_individual_trips.synthetic_held_intakes RENAME TO pending_intakes'); }
    expect(await count('ls_identity.accounts')).toBe(1); expect(await count('ls_identity.auth_tokens')).toBe(0); expect(await count('ls_individual_trips.registration_receipts')).toBe(0);
  });
  it('rolls back the complete claim when its final durable mark fails and rejects wrong AAD', async () => {
    const saved = input(); await registration().register(saved, randomUUID());
    await f.db.exec("CREATE FUNCTION ls_individual_trips.synthetic_fail_claim() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic final mark failure'; END$$; CREATE TRIGGER synthetic_claim_failure BEFORE UPDATE ON ls_individual_trips.pending_intakes FOR EACH ROW EXECUTE FUNCTION ls_individual_trips.synthetic_fail_claim();");
    try { await expect(trips().claimIntake(parent.actor, claim(saved))).rejects.toBeDefined(); }
    finally { await f.db.exec('DROP TRIGGER synthetic_claim_failure ON ls_individual_trips.pending_intakes; DROP FUNCTION ls_individual_trips.synthetic_fail_claim()'); }
    expect(await count('ls_individual_trips.state')).toBe(0); expect(await count('ls_individual_trips.operations')).toBe(0); expect(await count('ls_individual_trips.memberships')).toBe(0);
    await f.db.query('UPDATE ls_individual_trips.pending_intakes SET payload_ciphertext=$1', [seal(JSON.stringify(saved.intake), 'wrong-scope', f.config.keyring)]);
    await expect(trips().pendingIntakes(parent.actor)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(trips().claimIntake(parent.actor, claim(saved))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
  it('rejects retargeted ciphertext instead of exposing it to another native account', async () => {
    const saved = input(); await registration().register(saved, randomUUID()); const other = await f.account();
    await f.db.query('UPDATE ls_individual_trips.pending_intakes SET account_id=$1', [other.actor.id]);
    await expect(trips().pendingIntakes(other.actor)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(trips().claimIntake(other.actor, claim(saved))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
  it('retains pending forms safely when public submissions target a wrong-role or revoked household account', async () => {
    const wrong = await f.account('practitioner');
    await registration().register(input(wrong.email), randomUUID());
    await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true);
    await f.db.query("UPDATE ls_individual_trips.memberships SET state='revoked',revoked_at=$2 WHERE account_id=$1", [parent.actor.id, f.clock.now()]);
    await registration().register(input(), randomUUID());
    expect(await count('ls_individual_trips.registration_receipts')).toBe(2); expect(await count('ls_individual_trips.pending_intakes')).toBe(0); expect(await count('ls_identity.auth_mail_outbox')).toBe(0);
  });
  it('enforces mapping completeness and current native child eligibility, with no partial bootstrap', async () => {
    const saved = input(); saved.intake.children.push({ ...saved.intake.children[0]!, clientId: randomUUID(), name: 'Second sibling' });
    await registration().register(saved, randomUUID());
    await expect(trips().claimIntake(parent.actor, { ...claim(saved), childMapping: {} })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    const created = await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true);
    const older = await trips().execute(parent.actor, { type: 'child.save', operationId: randomUUID(), expectedRevision: created.revision, child: { name: 'Ineligible native child', age: 8, mediaUse: false, fishingExperience: '', ownsRod: false } });
    const before = await trips().read(parent.actor);
    await expect(trips().claimIntake(parent.actor, { ...claim(saved, older.revision), childMapping: Object.fromEntries(saved.intake.children.map(row => [row.clientId, older.id!])) })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(trips().claimIntake(parent.actor, { ...claim(saved, older.revision), childMapping: { [saved.intake.children[0]!.clientId]: older.id!, [saved.intake.children[1]!.clientId]: null } })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await trips().read(parent.actor)).toEqual(before);
  });
  it('explicitly dismisses only its own saved form, exposing the next batch without adopting or erasing data', async () => {
    const saved = Array.from({ length: 21 }, () => input());
    for (const form of saved) await registration().register(form, randomUUID());
    const before = await trips().pendingIntakes(parent.actor); expect(before.drafts).toHaveLength(20);
    const operationId = before.drafts[0]!.operationId, retained = (await rows('SELECT * FROM ls_individual_trips.pending_intakes WHERE operation_id=$1', [operationId]))[0];
    const other = await f.account(); await expect(trips().dismissIntake(other.actor, operationId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const first = await trips().dismissIntake(parent.actor, operationId); expect(first).toEqual({ status: 'dismissed', revision: 0, replayed: false });
    expect(await trips().dismissIntake(parent.actor, operationId)).toEqual({ ...first, replayed: true });
    expect((await rows('SELECT * FROM ls_individual_trips.pending_intakes WHERE operation_id=$1', [operationId]))[0]).toEqual(retained);
    const after = await trips().pendingIntakes(parent.actor); expect(after.drafts).toHaveLength(20); expect(after.drafts.some(row => row.operationId === operationId)).toBe(false);
    expect(new Set(after.drafts.map(row => row.operationId))).not.toEqual(new Set(before.drafts.map(row => row.operationId)));
    expect(await count('ls_individual_trips.memberships')).toBe(0); expect(await count('ls_individual_trips.state')).toBe(0);
    const form = saved.find(row => row.operationId === operationId)!;
    await expect(trips().claimIntake(parent.actor, claim(form))).rejects.toMatchObject({ code: 'CONFLICT' });
    const keep = saved.find(row => row.operationId === after.drafts[0]!.operationId)!; await trips().claimIntake(parent.actor, claim(keep));
    await expect(trips().dismissIntake(parent.actor, keep.operationId)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('explicit account recovery is neutral, scoped and request-bound', () => {
  it('renews only the current own unused invite with cooldown/replay and no identity changes', async () => {
    const saved = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(saved, randomUUID());
    const recovery = () => ({ operationId: randomUUID(), email: saved.email, locale: 'he' as const });
    await registration().resend(recovery(), randomUUID()); expect(await count('ls_identity.auth_mail_outbox')).toBe(1);
    advance(); const request = recovery(), requestId = randomUUID(); await registration().resend(request, requestId); await registration().resend(request, randomUUID());
    expect(await count('ls_identity.accounts')).toBe(2); expect(await count('ls_identity.auth_mail_outbox')).toBe(2);
    await registration().resend(recovery(), randomUUID()); expect(await count('ls_identity.auth_mail_outbox')).toBe(2);
    advance(); await registration().resend(recovery(), randomUUID()); expect(await count('ls_identity.auth_mail_outbox')).toBe(3);
    expect(await count('ls_individual_trips.pending_intakes')).toBe(1); expect(await count('ls_identity.reset_requests')).toBe(0);
  });
  it.each(['revoked', 'used', 'operator', 'legacy-expiry'] as const)('does not cross a later %s invite boundary', async kind => {
    const saved = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(saved, randomUUID()); const invited = await pendingAccount(saved); advance();
    if (kind === 'revoked') await f.db.query('UPDATE ls_identity.auth_tokens SET revoked_at=$1', [f.clock.now()]);
    if (kind === 'used') await f.db.query('UPDATE ls_identity.auth_tokens SET used_at=$1', [f.clock.now()]);
    if (kind === 'operator') await f.store.transaction(async tx => { const account = await accountById(tx, f.workspace, invited.accountId as typeof parent.actor.id); await issueAuthToken(tx, f.config, account!, { requestId: randomUUID(), now: f.clock.now() }, 'invite'); });
    if (kind === 'legacy-expiry') { advance(86400_000 * 2); await f.db.query('UPDATE ls_identity.auth_tokens SET revoked_at=$1', [f.clock.now()]); }
    const before = await count('ls_identity.auth_mail_outbox'); advance(86400_000 * 2); await pruneAuthEphemera(f.store, f.config, f.clock); expect(await registration().resend({ operationId: randomUUID(), email: saved.email, locale: 'en' }, randomUUID())).toEqual({ accepted: true });
    expect(await count('ls_identity.auth_mail_outbox')).toBe(before); expect(await count('ls_identity.reset_requests')).toBe(0);
  });
  it('retains expiry-only Fishing provenance while still pruning unrelated invitations', async () => {
    const saved = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(saved, randomUUID()); const own = await pendingAccount(saved);
    await f.db.query("UPDATE ls_identity.accounts SET state='invited',email_verified_at=NULL,password_hash=NULL WHERE id=$1", [parent.actor.id]);
    await f.store.transaction(async tx => { const account = await accountById(tx, f.workspace, parent.actor.id); await issueAuthToken(tx, f.config, account!, { requestId: randomUUID(), now: f.clock.now() }, 'invite'); });
    advance(86400_000 * 2); await pruneAuthEphemera(f.store, f.config, f.clock);
    const tokens = await rows<{ accountId: string; revoked: Date | null }>('SELECT account_id AS "accountId",revoked_at AS revoked FROM ls_identity.auth_tokens');
    expect(tokens.find(row => row.accountId === own.accountId)!.revoked).toBeNull(); expect(tokens.find(row => row.accountId === parent.actor.id)!.revoked).not.toBeNull();
    await expect(new IdentityAuthService(f.store, f.config, f.clock).consumePasswordToken('invite', own.token, 'Synthetic expired-link password 2026!', randomUUID())).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(await rows('SELECT token_digest FROM ls_identity.sessions WHERE revoked_at IS NULL AND expires_at>$1', [f.clock.now()])).toEqual([]);
  });
  it('keeps the original cleanup behavior when the optional Fishing receipt table is absent', async () => {
    await f.store.transaction(async tx => { const account = await accountById(tx, f.workspace, parent.actor.id); await issueAuthToken(tx, f.config, account!, { requestId: randomUUID(), now: f.clock.now() }, 'invite'); });
    advance(86400_000 * 2);
    await f.db.exec('ALTER TABLE ls_individual_trips.registration_receipts RENAME TO synthetic_legacy_hidden_receipts');
    try { await pruneAuthEphemera(f.store, f.config, f.clock); }
    finally { await f.db.exec('ALTER TABLE ls_individual_trips.synthetic_legacy_hidden_receipts RENAME TO registration_receipts'); }
    expect((await rows<{ revoked: Date | null }>('SELECT revoked_at AS revoked FROM ls_identity.auth_tokens'))[0]!.revoked).not.toBeNull();
  });
  it('queues only an exact native reset request for a verified active parent with saved intake and replays once', async () => {
    const saved = input(); await registration().register(saved, randomUUID()); advance(); const request = { operationId: randomUUID(), email: parent.email, locale: 'he' as const }, requestId = randomUUID();
    await registration().resend(request, requestId); await registration().resend(request, randomUUID());
    expect(await rows('SELECT request_id FROM ls_identity.reset_requests')).toEqual([{ request_id: requestId }]); expect(await count('ls_identity.auth_tokens')).toBe(0); expect(await count('ls_identity.auth_mail_outbox')).toBe(0);
    await registration().resend({ ...request, operationId: randomUUID() }, randomUUID()); expect(await count('ls_identity.reset_requests')).toBe(1);
    await expect(registration().resend({ ...request, locale: 'en' }, randomUUID())).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('rolls back the reset intent when the recovery receipt cannot be committed', async () => {
    const saved = input(), sameRequestId = randomUUID(); await registration().register(saved, sameRequestId); advance();
    await expect(registration().resend({ operationId: randomUUID(), email: parent.email, locale: 'en' }, sameRequestId)).rejects.toBeDefined();
    expect(await count('ls_identity.reset_requests')).toBe(0); expect(await count('ls_individual_trips.recovery_requests')).toBe(1); expect(await count('ls_individual_trips.registration_receipts')).toBe(1);
  });
  it('also admits active program membership or original trip activation proof on explicit resend', async () => {
    await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true);
    await registration().resend({ operationId: randomUUID(), email: parent.email, locale: 'en' }, randomUUID());
    const saved = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(saved, randomUUID()); await activated(saved); advance();
    await registration().resend({ operationId: randomUUID(), email: saved.email, locale: 'en' }, randomUUID()); expect(await count('ls_identity.reset_requests')).toBe(2);
  });
  it('suppresses unknown/unproven/wrong-role/revoked/unverified identities without discarding grants or creating identities', async () => {
    for (const kind of ['unknown', 'unproven', 'wrong-role', 'revoked', 'unverified', 'membership-revoked']) {
      const candidate = await f.account();
      if (kind !== 'unproven' && kind !== 'unknown') await registration().register(input(candidate.email), randomUUID());
      if (kind === 'wrong-role') await f.db.query("UPDATE ls_identity.accounts SET role='adult_client' WHERE id=$1", [candidate.actor.id]);
      if (kind === 'revoked') await f.db.query("UPDATE ls_identity.accounts SET state='revoked' WHERE id=$1", [candidate.actor.id]);
      if (kind === 'unverified') await f.db.query("UPDATE ls_identity.accounts SET state='invited',email_verified_at=NULL,password_hash=NULL WHERE id=$1", [candidate.actor.id]);
      if (kind === 'membership-revoked') { await trips().execute(candidate.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true); await f.db.query("UPDATE ls_individual_trips.memberships SET state='revoked',revoked_at=$2 WHERE account_id=$1", [candidate.actor.id, f.clock.now()]); }
      advance();
      expect(await registration().resend({ operationId: randomUUID(), email: kind === 'unknown' ? 'synthetic-unknown@example.invalid' : candidate.email, locale: 'en' }, randomUUID())).toEqual({ accepted: true });
    }
    expect(await count('ls_identity.reset_requests')).toBe(0); expect(await count('ls_identity.auth_mail_outbox')).toBe(0);
  });
});

describe('complete returning-family submissions queue access through native recovery', () => {
  it('queues one access request for an active Fishing member without touching credentials or household', async () => {
    await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile('Keep existing household') }, true);
    const state = await trips().read(parent.actor), credentials = await rows('SELECT * FROM ls_identity.accounts WHERE id=$1', [parent.actor.id]);
    const saved = input(), requestId = randomUUID(); await registration().register(saved, requestId); await registration().register(saved, randomUUID());
    expect(await rows('SELECT request_id FROM ls_identity.reset_requests')).toEqual([{ request_id: requestId }]);
    expect(await rows('SELECT * FROM ls_identity.accounts WHERE id=$1', [parent.actor.id])).toEqual(credentials); expect(await trips().read(parent.actor)).toEqual(state);
    expect(await count('ls_identity.auth_tokens')).toBe(0); expect(await count('ls_identity.auth_mail_outbox')).toBe(0); expect(await count('ls_individual_trips.pending_intakes')).toBe(1);
    await expect(registration().register({ ...saved, intake: { ...saved.intake, profile: profile('Changed') } }, randomUUID())).rejects.toMatchObject({ code: 'CONFLICT' });
    const { intake: removed, ...legacy } = input(); void removed; advance(); await registration().register(legacy, randomUUID());
    expect(await count('ls_identity.reset_requests')).toBe(1);
  });
  it('also admits the active originally trip-created parent without granting membership', async () => {
    const original = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(original, randomUUID()); await activated(original); advance();
    const requestId = randomUUID(), next = input(original.email); await registration().register(next, requestId);
    expect(await rows('SELECT request_id FROM ls_identity.reset_requests')).toEqual([{ request_id: requestId }]); expect(await count('ls_individual_trips.memberships')).toBe(0);
    expect(await count('ls_individual_trips.pending_intakes')).toBe(2);
  });
  it('shares the per-email cooldown between complete submissions and resend in both directions', async () => {
    await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true);
    const first = randomUUID(); await registration().register(input(), first);
    await registration().resend({ operationId: randomUUID(), email: parent.email, locale: 'en' }, randomUUID()); expect(await count('ls_identity.reset_requests')).toBe(1);
    advance(); const second = randomUUID(); await registration().resend({ operationId: randomUUID(), email: parent.email, locale: 'he' }, second);
    await registration().register(input(), randomUUID()); expect(await count('ls_identity.reset_requests')).toBe(2);
    advance(); const third = randomUUID(); await registration().register(input(), third);
    expect((await rows<{ request_id: string }>('SELECT request_id FROM ls_identity.reset_requests')).map(row => row.request_id).sort()).toEqual([first, second, third].sort());
  });
  it('refreshes a still-live own invite only for a complete new form outside shared cooldown', async () => {
    const first = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(first, randomUUID()); const original = await pendingAccount(first);
    const tooSoon = input(first.email); await registration().register(tooSoon, randomUUID()); expect(await count('ls_identity.auth_mail_outbox')).toBe(1);
    advance(); const next = input(first.email), requestId = randomUUID(); await registration().register(next, requestId); await registration().register(next, randomUUID());
    const refreshed = await pendingAccount(next); expect(refreshed.accountId).toBe(original.accountId); expect(refreshed.token).not.toBe(original.token);
    expect(await count('ls_identity.accounts')).toBe(2); expect(await count('ls_identity.auth_mail_outbox')).toBe(2);
    expect((await rows<{ outbox_id: string }>('SELECT outbox_id FROM ls_individual_trips.registration_receipts WHERE request_id=$1', [requestId]))[0]!.outbox_id).toBe(refreshed.id);
    await registration().resend({ operationId: randomUUID(), email: first.email, locale: 'en' }, randomUUID()); expect(await count('ls_identity.auth_mail_outbox')).toBe(2);
    advance(); const { intake: removed, ...legacy } = input(first.email); void removed; await registration().register(legacy, randomUUID()); expect(await count('ls_identity.auth_mail_outbox')).toBe(2);
    expect(await count('ls_identity.reset_requests')).toBe(0);
  });
  it('queues exactly one renewed invite for an expired complete submission and can resend it again later', async () => {
    const original = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(original, randomUUID());
    advance(86400_000 * 2); await pruneAuthEphemera(f.store, f.config, f.clock);
    const next = input(original.email), requestId = randomUUID(); await registration().register(next, requestId); await registration().register(next, randomUUID());
    expect(await count('ls_identity.auth_tokens')).toBe(2); expect(await count('ls_identity.auth_mail_outbox')).toBe(2);
    const current = await pendingAccount(next); expect((await rows<{ id: string }>("SELECT id FROM ls_identity.auth_mail_outbox WHERE state='queued'"))).toEqual([{ id: current.id }]);
    await registration().resend({ operationId: randomUUID(), email: original.email, locale: 'en' }, randomUUID()); expect(await count('ls_identity.auth_tokens')).toBe(2);
    advance(); await registration().resend({ operationId: randomUUID(), email: original.email, locale: 'en' }, randomUUID());
    expect(await count('ls_identity.auth_tokens')).toBe(3); expect(await count('ls_identity.auth_mail_outbox')).toBe(3);
  });
  it('does not bootstrap active access-email eligibility from anonymous intake or change suppressed identities', async () => {
    await registration().register(input(), randomUUID()); advance(); await registration().register(input(), randomUUID());
    expect(await count('ls_individual_trips.pending_intakes')).toBe(2); expect(await count('ls_identity.reset_requests')).toBe(0);
    const wrong = await f.account('practitioner'); await registration().register(input(wrong.email), randomUUID());
    await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true);
    await f.db.query("UPDATE ls_individual_trips.memberships SET state='revoked',revoked_at=$2 WHERE account_id=$1", [parent.actor.id, f.clock.now()]); advance();
    await registration().register(input(), randomUUID()); expect(await count('ls_identity.reset_requests')).toBe(0); expect(await count('ls_identity.auth_mail_outbox')).toBe(0);
  });
  it.each(['used', 'revoked', 'operator'] as const)('preserves the %s invite boundary on complete submit', async kind => {
    const first = input(`synthetic-${randomUUID()}@example.invalid`); await registration().register(first, randomUUID()); const invited = await pendingAccount(first); advance();
    if (kind === 'used') await f.db.query('UPDATE ls_identity.auth_tokens SET used_at=$1', [f.clock.now()]);
    if (kind === 'revoked') await f.db.query('UPDATE ls_identity.auth_tokens SET revoked_at=$1', [f.clock.now()]);
    if (kind === 'operator') await f.store.transaction(async tx => { const account = await accountById(tx, f.workspace, invited.accountId as typeof parent.actor.id); await issueAuthToken(tx, f.config, account!, { requestId: randomUUID(), now: f.clock.now() }, 'invite'); });
    advance(); const before = await rows('SELECT * FROM ls_identity.auth_tokens'); await registration().register(input(first.email), randomUUID());
    expect(await rows('SELECT * FROM ls_identity.auth_tokens')).toEqual(before); expect(await count('ls_identity.reset_requests')).toBe(0);
  });
  it('rolls back returning access intent if the immutable intake cannot be saved', async () => {
    await trips().execute(parent.actor, { type: 'household.create', operationId: randomUUID(), expectedRevision: 0, profile: profile() }, true);
    await f.db.exec('ALTER TABLE ls_individual_trips.pending_intakes RENAME TO synthetic_held_intakes');
    try { await expect(registration().register(input(), randomUUID())).rejects.toBeDefined(); }
    finally { await f.db.exec('ALTER TABLE ls_individual_trips.synthetic_held_intakes RENAME TO pending_intakes'); }
    expect(await count('ls_identity.reset_requests')).toBe(0); expect(await count('ls_individual_trips.registration_receipts')).toBe(0); expect(await count('ls_individual_trips.recovery_requests')).toBe(0);
  });
});
