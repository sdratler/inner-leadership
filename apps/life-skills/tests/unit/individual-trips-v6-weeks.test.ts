import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { tripDatabase } from '../fixtures/individual-trips-database.ts';
import type { Actor } from '../../src/features/identity/types.ts';
import type { IdentityStore } from '../../src/features/identity/store.ts';
import { IndividualTripStore } from '../../src/features/individual-trips/store.ts';
import { TripPurchases } from '../../src/features/individual-trips/purchases.ts';
import { TripPurchaseWebhook } from '../../src/features/individual-trips/purchase-webhook.ts';
import type { TripInvoiceOrder } from '../../src/features/individual-trips/invoice-issuer.ts';
import type { VerifiedTripInvoice } from '../../src/features/individual-trips/invoice-provider.ts';
import type { TripDepartureInput, TripReply } from '../../src/features/individual-trips/contract.ts';
import { ownerDemandRows } from '../../src/features/individual-trips/owner-demand.ts';
import { dueMinor, tripDemand } from '../../src/features/individual-trips/engine.ts';
import { publishedTripWeeks } from '../../src/features/individual-trips/week-catalogue.ts';
import { deliverTripOperationalMail, TRIP_OPERATIONAL_MAIL_VERSION, type TripSettlementMailGrant } from '../../src/features/individual-trips/operational-mail.ts';
import { blindEmail, unseal } from '../../src/features/identity/crypto.ts';

let fx: Awaited<ReturnType<typeof tripDatabase>>, trips: IndividualTripStore, grants: TripSettlementMailGrant[];
const network = vi.fn(async () => { throw Error('REAL_NETWORK_DENIED'); });
const profile = { guardianName: 'Synthetic week parent', phone: '', pickupAreas: [], contactConsent: true, marketingConsent: false };
const target = 'postgresql://synthetic.invalid/no-connection';
beforeAll(async () => {
  vi.stubGlobal('fetch', network); fx = await tripDatabase();
  await fx.db.exec(await readFile(new URL('../../src/features/individual-trips/mail-schema.sql', import.meta.url), 'utf8'));
}, 25000);
beforeEach(async () => {
  await fx.db.exec('TRUNCATE ls_individual_trips.state,ls_individual_trips.state_chunks,ls_individual_trips.memberships,ls_individual_trips.operations CASCADE');
  grants = []; trips = new IndividualTripStore(fx.store, fx.config, fx.tripConfig, fx.clock, { queueMail: true, onSettlementCommitted: grant => grants.push(grant) });
});
afterAll(async () => { try { expect(network).not.toHaveBeenCalled(); await fx?.db.close(); } finally { vi.unstubAllGlobals(); } });
async function command(actor: Actor, value: Record<string, unknown>, enrollment = false): Promise<TripReply> {
  const revision = enrollment ? 0 : (await trips.read(actor)).revision;
  return trips.execute(actor, { operationId: randomUUID(), expectedRevision: revision, ...value }, enrollment);
}
async function family(actor = fx.parent.actor, count = 2) {
  const created = await command(actor, { type: 'household.create', profile }, true), ids: string[] = [];
  for (let index = 0; index < count; index++) ids.push((await command(actor, { type: 'child.save', child: { name: 'Synthetic week child ' + index, age: 9 + index, mediaUse: false, ownsRod: false, fishingExperience: '' } })).id!);
  return { householdId: created.householdId!, childIds: ids, actor };
}
function day(date: string, limit = 10, alternateMeeting = false): TripDepartureInput {
  return { catalogueId: 'standard-full-day-v1', kind: 'local', title: 'Synthetic configured day', venue:'Fixture fishing venue', configuredDate: date, season: 'summer', published: true,
    desiredChildLimit: limit, activityChildLimit: limit, sonAttending: true, otherNonpayingChildren: [], transport: { verified: true, totalSeats: 12, driverAdults: 1, otherAdults: 0, vehicleId: 'fixture-van' },
    ownerResourceId: 'fixture-owner', minimumPaid: 1, operationalReady: true, pickupHub: { id: 'fixture-hub', label: 'Fixture hub', permissionConfirmed: true },
    ...(alternateMeeting ? {meetingOptions:[{id:'gate',label:'Day gate '+date,mode:'dropoff' as const,meetAt:date+'T12:30:00Z',collectAt:date+'T19:30:00Z'}]} : {}),
    departureAt: date + 'T12:00:00Z', returnAt: date + 'T20:00:00Z', fishingStartAt: date + 'T13:00:00Z', fishingEndAt: date + 'T19:00:00Z', mediaGroup: 'no', equipment: 'Bait and rod use', water: 'Water' };
}
async function configuredWeek(count: 4 | 5 = 4, limit = 10, alternateMeeting = false) {
  const ids: string[] = [];
  for (let index = 0; index < count; index++) ids.push((await command(fx.owner.actor, { type: 'departure.save', departure: day('2027-06-' + (14 + index), limit, alternateMeeting) })).id!);
  const prices = ids.map((departureId, index) => ({ departureId, firstMinor: 10000 + index * 100, secondMinor: 6000 + index * 100 }));
  const week = await command(fx.owner.actor, { type: 'week.save', week: { title: 'Synthetic actual4/5-day configuration', startDate: '2027-06-14', componentCount: count, departureIds: ids, published: true, prices,
    terms: { cancellationBasis: 'actual_component_paid_value', creditTermsAcknowledged: true, note: 'Explicit owner-entered per-day allocation; existing24h credit terms' } } });
  return { id: week.id!, ids, prices };
}
async function preparedWeek(count: 4 | 5 = 4) {
  const parent = await family(), week = await configuredWeek(count);
  const prepared = await command(fx.owner.actor, { type: 'week.offer.prepare', weekId: week.id, householdId: parent.householdId, childIds: parent.childIds, ownerNote: '' });
  let state = await trips.read(fx.parent.actor);
  expect(state.weeks).toBeUndefined();
  expect(state.publishedWeeks).toHaveLength(1);
  expect(state.publishedWeeks![0]?.eligibleChildIds).toEqual(parent.childIds);
  const bundle = state.weekBundles![0]!;
  await trips.recordManualDelivery(fx.owner.actor, { type: 'delivery.record_sent', operationId: randomUUID(), expectedRevision: (await trips.read(fx.owner.actor)).revision,
    offerId: bundle.paymentOfferId, sentAt: fx.clock.now().toISOString() }, 'Synthetic only: accepted manual offer delivery');
  state = await trips.read(fx.parent.actor);
  await command(fx.parent.actor, { type: 'week.accept', bundleId: bundle.id, quoteId: bundle.quoteId, components: state.offers.map(offer => ({ offerId: offer.id, quoteId: offer.quoteId, acceptedDate: offer.snapshot.date, pickupHubId: offer.snapshot.pickupHubId })) });
  return { parent, week, bundle, prepared };
}

it('serializes competing SQL week holds, replays exactly once, and exposes only the eligible family view', async () => {
  const first = await family(), secondIdentity = await fx.account(), second = await family(secondIdentity.actor), week = await configuredWeek(4, 3);
  const revision = (await trips.read(fx.owner.actor)).revision;
  const inputs = [first, second].map(parent => ({ type: 'week.offer.prepare', operationId: randomUUID(), expectedRevision: revision, weekId: week.id, householdId: parent.householdId, childIds: parent.childIds, ownerNote: '' }));
  const results = await Promise.allSettled(inputs.map(input => trips.execute(fx.owner.actor, input)));
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
  const winner = results.findIndex(result => result.status === 'fulfilled');
  const replay = await trips.execute(fx.owner.actor, inputs[winner]); expect(replay.replayed).toBe(true);
  const state = await trips.read(fx.owner.actor); expect(state.weekBundles).toHaveLength(1); expect(state.offers).toHaveLength(4);
  const own = await trips.read(winner === 0 ? fx.parent.actor : secondIdentity.actor), other = await trips.read(winner === 0 ? secondIdentity.actor : fx.parent.actor);
  expect(own.weekBundles).toHaveLength(1); expect(other.weekBundles).toHaveLength(0); expect(other.offers).toHaveLength(0);
  expect(own.weeks).toBeUndefined(); expect(other.weeks).toBeUndefined();
  const published = publishedTripWeeks(state, fx.clock.now(), state.households.find(row => row.id === first.householdId));
  expect(published).toHaveLength(1); expect(JSON.stringify(published)).not.toMatch(/guardianName|email|vehicleId|mediaGroup|Synthetic week child/);
  const ineligible = structuredClone(state.households[0]!); ineligible.children.forEach(child => { child.age = 8; });
  expect(publishedTripWeeks(state, fx.clock.now(), ineligible)).toEqual([]);
  expect((await fx.db.query('SELECT id FROM ls_individual_trips.operational_mail WHERE operation_id=$1', [inputs[winner]!.operationId])).rows).toHaveLength(1);
});

it('serializes a real one-Sunday activation across separate types and nonoverlapping resource labels', async () => {
  const sunday = day('2026-12-13'), keys: TripDepartureInput = { ...day('2026-12-13'), kind: 'keys', catalogueId: 'keys-v1', ownerResourceId: 'renamed-owner', sonAttending: false,
    departureAt: '2026-12-13T21:00:00Z', returnAt: '2026-12-14T03:00:00Z', fishingStartAt: '2026-12-13T22:00:00Z', fishingEndAt: '2026-12-14T02:00:00Z', transport: { verified: true, totalSeats: 12, driverAdults: 1, otherAdults: 0, vehicleId: 'other-van' } };
  const operations = [sunday, keys].map(departure => ({ type: 'departure.save', operationId: randomUUID(), expectedRevision: 0, departure }));
  const result = await Promise.allSettled(operations.map(input => trips.execute(fx.owner.actor, input)));
  expect(result.filter(row => row.status === 'fulfilled')).toHaveLength(1); expect(result.filter(row => row.status === 'rejected')).toHaveLength(1);
  const state = await trips.read(fx.owner.actor), loser = result.findIndex(row => row.status === 'rejected');
  await expect(trips.execute(fx.owner.actor, { ...operations[loser], operationId: randomUUID(), expectedRevision: state.revision })).rejects.toMatchObject({ code: 'CONFLICT' });
  expect((await trips.read(fx.owner.actor)).departures).toHaveLength(1);
});

it('includes each component’s frozen family meeting in the one weekly offer email',async()=>{
  const parent=await family(),week=await configuredWeek(4,10,true);
  const cmd={type:'week.offer.prepare',operationId:randomUUID(),expectedRevision:(await trips.read(fx.owner.actor)).revision,weekId:week.id,householdId:parent.householdId,childIds:parent.childIds,ownerNote:'',meetingIds:Object.fromEntries(week.ids.map(id=>[id,'gate']))};
  await trips.execute(fx.owner.actor,cmd);
  const {rows}=await fx.db.query<{id:string;payload_ciphertext:string}>('SELECT id,payload_ciphertext FROM ls_individual_trips.operational_mail WHERE operation_id=$1',[cmd.operationId]);
  expect(rows).toHaveLength(1);
  const text=JSON.parse(unseal(rows[0]!.payload_ciphertext,'trip-mail:'+fx.workspace+':'+rows[0]!.id,fx.config.keyring)).text;
  for(const day of [14,15,16,17]) expect(text).toContain('Parent drop-off and pickup · Day gate 2027-06-'+day);
  expect(text).toContain('8:30 AM'); expect(text).toContain('3:30 PM');
});

it('binds newly finalized non-anchor cancellation mail to that exact day after verified invoice closure', async () => {
  const { bundle, parent } = await preparedWeek(), state = await trips.read(fx.parent.actor), anchor = state.offers.find(row => row.id === bundle.paymentOfferId)!;
  const amount = dueMinor(state, anchor), orderId = randomUUID(), emailBlind = blindEmail(fx.parent.email, fx.config.lookupKey);
  await trips.withFamilyPurchase(fx.parent.actor, anchor.id, anchor.quoteId, (_state, offer, _email, now) => {
    offer.cardOrder = { id: orderId, startedAt: now.toISOString(), emailBlind };
    offer.invoice = { id: 'in_closureFixture', url: '', amountMinor: amount, customerId: 'cus_closureFixture', customerEmailBlind: emailBlind, status: 'open', allPaymentsReconciled: false };
    return { changed: true, value: null };
  });
  const lastId = bundle.componentOfferIds.at(-1)!;
  await command(fx.parent.actor, { type: 'booking.cancel', offerId: lastId, childIds: [parent.childIds[0]], reason: 'parent' });
  const invoice: VerifiedTripInvoice = { id: 'in_closureFixture', object: 'invoice', livemode: false, currency: 'usd', customer: 'cus_closureFixture', customer_email: fx.parent.email, status: 'void', collection_method: 'send_invoice', total: amount, amount_due: amount, amount_paid: 0, amount_remaining: amount, amount_paid_off_stripe: 0, starting_balance: 0, hosted_invoice_url: null,
    metadata: { fishing_workspace_id: fx.workspace, fishing_household_id: parent.householdId, fishing_offer_id: anchor.id, fishing_quote_id: anchor.quoteId, fishing_order_id: orderId }, payments: [] };
  await trips.settlePurchase(invoice); await trips.settlePurchase(invoice); expect(grants).toHaveLength(1);
  const row = (await fx.db.query<{ id: string; payload_ciphertext: string; kind: string }>('SELECT id,payload_ciphertext,kind FROM ls_individual_trips.operational_mail WHERE operation_id=$1', [grants[0]!.operationId])).rows[0]!;
  const payload = JSON.parse(unseal(row.payload_ciphertext, `trip-mail:${fx.workspace}:${row.id}`, fx.config.keyring));
  expect(row.kind).toBe('cancellation'); expect(payload.settlement.cancellationComponents).toEqual([expect.objectContaining({ offerId: lastId, childId: parent.childIds[0] })]);
  await fx.store.transaction(tx => trips.assertSettlementMail(tx, payload.settlement));
  expect((await trips.read(fx.parent.actor)).creditLedger).toHaveLength(0);
});

it('rolls back every day and operation if queue insertion fails after atomic preparation', async () => {
  const parent = await family(), week = await configuredWeek(), before = await trips.read(fx.owner.actor);
  const failing: IdentityStore = { transaction: task => fx.store.transaction(tx => task({ query: async <T extends object>(sql: string, values: readonly unknown[] = []) => {
    if (sql.includes('INSERT INTO ls_individual_trips.operational_mail')) throw Error('fixture queue unavailable'); return tx.query<T>(sql, values);
  } })) };
  const broken = new IndividualTripStore(failing, fx.config, fx.tripConfig, fx.clock, { queueMail: true });
  const operationId = randomUUID();
  await expect(broken.execute(fx.owner.actor, { type: 'week.offer.prepare', operationId, expectedRevision: before.revision, weekId: week.id, householdId: parent.householdId, childIds: parent.childIds, ownerNote: '' })).rejects.toThrow('fixture queue unavailable');
  expect(await trips.read(fx.owner.actor)).toEqual(before);
  expect((await fx.db.query('SELECT operation_id FROM ls_individual_trips.operations WHERE operation_id=$1', [operationId])).rows).toHaveLength(0);
});

it('retains free week request history and withdrawal without creating a hold/payment, and refuses revoked membership', async () => {
  const parent = await family(), week = await configuredWeek(), revision = (await trips.read(fx.parent.actor)).revision, operationId = randomUUID();
  const input = { type: 'week.request', operationId, expectedRevision: revision, weekId: week.id, weekRevision:1, dates:['2027-06-14','2027-06-15','2027-06-16','2027-06-17'], childIds: parent.childIds, note: 'Synthetic free interest' };
  await expect(trips.execute(fx.parent.actor,{...input,dates:[...input.dates.slice(0,3),'2027-06-18']})).rejects.toMatchObject({code:'CONFLICT'});
  await expect(trips.execute(fx.parent.actor,{...input,weekRevision:2})).rejects.toMatchObject({code:'CONFLICT'});
  const saved = await trips.execute(fx.parent.actor, input); expect((await trips.execute(fx.parent.actor, input)).replayed).toBe(true);
  const ownerState=await trips.read(fx.owner.actor);
  expect(tripDemand(ownerState).uniqueChildren).toBe(parent.childIds.length);
  expect(ownerDemandRows(ownerState,input.dates[0]!,'local').filter(r=>r.activeInterest)).toHaveLength(parent.childIds.length);
  const parentProjection=await trips.read(fx.parent.actor);
  expect(parentProjection.groupSummaries!.map(r=>r.interestedChildren)).toEqual(input.dates.map(()=>parent.childIds.length));
  await command(fx.parent.actor, { type: 'week.withdraw', interestId: saved.id });
  expect(tripDemand(await trips.read(fx.owner.actor)).uniqueChildren).toBe(0);
  const state = await trips.read(fx.parent.actor); expect(state.households[0]!.weekInterests![0]).toMatchObject({ status: 'withdrawn', dates: ['2027-06-14', '2027-06-15', '2027-06-16', '2027-06-17'] });
  expect(state.households[0]!.weekInterests![0]!.history).toHaveLength(1); expect(state.offers).toHaveLength(0); expect(state.receipts).toHaveLength(0);
  await fx.db.query("UPDATE ls_individual_trips.memberships SET state='revoked',revoked_at=$2 WHERE account_id=$1", [fx.parent.actor.id, fx.clock.now()]);
  await expect(command(fx.owner.actor, { type: 'week.offer.prepare', weekId: week.id, householdId: parent.householdId, childIds: parent.childIds, ownerNote: '' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(trips.read(fx.parent.actor)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});

it.each([4, 5] as const)('uses one retry-safe invoice for%d day inventories; verified settlement/replay allocates actual values and sends only the bound payment job', async count => {
  const { bundle, parent, week } = await preparedWeek(count);
  let invoice: VerifiedTripInvoice;
  const issue = vi.fn(async (order: TripInvoiceOrder, checkpoint?: (stage: 'customer' | 'invoice', id: string) => Promise<void>) => {
    await checkpoint?.('customer', 'cus_weekFixture'); await checkpoint?.('invoice', 'in_weekFixture');
    const total = order.lines.reduce((sum, line) => sum + line.amountMinor, 0); expect(order.lines).toHaveLength(count * 2);
    invoice = { id: 'in_weekFixture', object: 'invoice', livemode: false, currency: 'usd', customer: 'cus_weekFixture', customer_email: order.email, status: 'open', collection_method: 'send_invoice', total, amount_due: total, amount_paid: 0, amount_remaining: total, amount_paid_off_stripe: 0, starting_balance: 0, hosted_invoice_url: 'https://invoice.stripe.com/i/weekFixture',
      metadata: { fishing_workspace_id: order.workspaceId, fishing_household_id: order.householdId, fishing_offer_id: order.offerId, fishing_quote_id: order.quoteId, fishing_order_id: order.id }, payments: [] };
    return structuredClone(invoice);
  });
  const send = vi.fn(async () => {}), provider = { lookup: vi.fn(async () => structuredClone(invoice!)) }, purchases = new TripPurchases(trips, { issue, send }, provider);
  let state = await trips.read(fx.parent.actor); const anchor = state.offers.find(row => row.id === bundle.paymentOfferId)!;
  const input = { action: 'purchase' as const, offerId: anchor.id, quoteId: anchor.quoteId, expectedAmountMinor: dueMinor(state, anchor) };
  await purchases.execute(fx.parent.actor, input); await purchases.execute(fx.parent.actor, input); expect(issue).toHaveBeenCalledTimes(1); expect(send).toHaveBeenCalledTimes(1);
  const childOffer = state.offers.find(row => row.id !== anchor.id)!;
  await expect(purchases.execute(fx.parent.actor, { ...input, offerId: childOffer.id, quoteId: childOffer.quoteId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(grants).toHaveLength(0);
  const timestamp = Math.floor(fx.clock.now().getTime() / 1000), secret = 'synthetic signed webhook';
  invoice = { ...invoice!, status: 'paid', amount_paid: input.expectedAmountMinor, amount_remaining: 0, payments: [{ id: 'inpay_weekFixture', object: 'invoice_payment', invoice: invoice!.id, status: 'paid', amount_paid: input.expectedAmountMinor, currency: 'usd', livemode: false, payment: { type: 'payment_intent', payment_intent: 'pi_weekFixture' }, status_transitions: { paid_at: timestamp } }] };
  const raw = JSON.stringify({ id: 'evt_weekFixture', type: 'invoice.paid', livemode: false, data: { object: { id: invoice.id, object: 'invoice', metadata: invoice.metadata } } });
  const hook = new TripPurchaseWebhook(trips, provider, secret, 'acct_weekFixture', false), request = () => new Request(fx.origin + '/api/individual-trips/stripe-webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${createHmac('sha256', secret).update(timestamp + '.' + raw).digest('hex')}` }, body: raw });
  await hook.handle(request()); await hook.handle(request()); state = await trips.read(fx.parent.actor);
  expect(state.receipts).toHaveLength(1); expect(state.allocations).toHaveLength(count * 2); expect(state.offers.every(offer => offer.children.every(child => child.status === 'confirmed'))).toBe(true); expect(grants).toHaveLength(1);
  const bound: IdentityStore = { transaction: fx.store.transaction, bindDatabaseTarget: expected => expected === target ? bound : null };
  const mailSend = vi.fn(async () => ({ providerId: 'synthetic-week-payment' }));
  const env = { LS_DATABASE_URL: target, LS_INDIVIDUAL_TRIPS_ENABLED: 'true', LS_INDIVIDUAL_TRIPS_WORKSPACE_ID: fx.workspace, LS_INDIVIDUAL_TRIPS_OWNER_ACCOUNT_ID: fx.owner.actor.id, LS_INDIVIDUAL_TRIPS_OPERATIONAL_EMAIL_ENABLED: 'true', LS_AUTH_EMAIL_ENABLED: 'true', LS_AUTH_EMAIL_PROVIDER: 'gmail', LS_AUTH_GOOGLE_CLIENT_ID: 'fixture', LS_AUTH_GOOGLE_CLIENT_SECRET: 'fixture', LS_AUTH_GOOGLE_REFRESH_TOKEN: 'fixture', LS_AUTH_EMAIL_FROM: 'office@bneineviimacademy.org' };
  expect(await deliverTripOperationalMail({ store: bound, identity: fx.config, tripConfig: fx.tripConfig, clock: fx.clock, trips, settlementGrant: grants[0]! }, grants[0]!.operationId, env, { purpose: TRIP_OPERATIONAL_MAIL_VERSION, workspaceId: fx.workspace, origin: fx.origin, databaseUrl: target }, before => ({ nonIdempotent: true, send: async message => { expect(message.to).toBe(fx.parent.email); expect(message.text).toContain('2027-06-14'); expect(message.text).toContain('2027-06-' + (13 + count)); await before(message); return mailSend(); } }))).toEqual([expect.objectContaining({ state: 'sent', kind: 'payment' })]);
  expect(mailSend).toHaveBeenCalledTimes(1);
  const lastId = bundle.componentOfferIds.at(-1)!;
  await command(fx.parent.actor, { type: 'booking.cancel', offerId: lastId, childIds: [parent.childIds[0]], reason: 'parent' });
  await command(fx.parent.actor, { type: 'booking.cancel', offerId: lastId, childIds: [parent.childIds[0]], reason: 'parent' });
  state = await trips.read(fx.parent.actor); expect(state.creditLedger).toEqual([expect.objectContaining({ amountMinor: week.prices.at(-1)!.firstMinor, offerId: lastId })]);
});
