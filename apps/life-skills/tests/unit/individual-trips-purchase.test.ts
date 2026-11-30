import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { tripDatabase } from '../fixtures/individual-trips-database.ts';
import type { Actor } from '../../src/features/identity/types.ts';
import type { TripInvoiceCheckpoint, TripInvoiceOrder, TripInvoiceRecovery } from '../../src/features/individual-trips/invoice-issuer.ts';
import type { VerifiedTripInvoice } from '../../src/features/individual-trips/invoice-provider.ts';
import { TripPurchaseWebhook } from '../../src/features/individual-trips/purchase-webhook.ts';
import { TripPurchases, tripPurchaseSchema } from '../../src/features/individual-trips/purchases.ts';
import { applyTripCommand, projectTripState } from '../../src/features/individual-trips/engine.ts';

let db: Awaited<ReturnType<typeof tripDatabase>>;
beforeAll(async () => { db = await tripDatabase(); }, 25000);
afterAll(async () => { await db?.db.close(); });

it('takes an accepted family purchase from a private itemized invoice through a signed, replay-safe seat confirmation', async () => {
  const { trips, parent, owner } = db;
  async function command(actor: Actor, value: Record<string, unknown>, enroll = false) {
    return trips.execute(actor, { operationId: randomUUID(), expectedRevision: enroll ? 0 : (await trips.read(actor)).revision, ...value }, enroll);
  }
  const household = await command(parent.actor, { type: 'household.create', profile: {
    guardianName: 'Synthetic adult', phone: '', pickupAreas: [], contactConsent: true, marketingConsent: false,
  } }, true);
  const children: string[] = [];
  for (const age of [9,17]) {
    const child = await command(parent.actor, { type: 'child.save', child: { name: 'Private child ' + age, age, ownsRod: false, mediaUse: false, fishingExperience: '' } });
    children.push(child.id!);
  }
  const sunday = db.clock.now();
  sunday.setUTCDate(sunday.getUTCDate() + 14 - sunday.getUTCDay());
  async function offerFor(offset: number, childIds: string[]) {
    const day = new Date(sunday); day.setUTCDate(day.getUTCDate() + offset);
    const date = day.toISOString().slice(0,10);
    const trip = await command(owner.actor, { type:'departure.save', departure: {kind:'local',title:'Native fixture',venue:'Synthetic freshwater lake, Boca Raton',desiredChildLimit:8,activityChildLimit:8,
      sonAttending:false,otherNonpayingChildren:[],transport:{verified:true,totalSeats:8,driverAdults:1,otherAdults:0,vehicleId:'fixture'},ownerResourceId:'native',
      minimumPaid:1,operationalReady:true,pickupHub:{id:'local',label:'Local hub',permissionConfirmed:true},departureAt:date+'T15:00:00Z',returnAt:date+'T20:00:00Z',
      fishingStartAt:date+'T16:00:00Z',fishingEndAt:date+'T19:00:00Z',mediaGroup:'no',equipment:'Rods',water:'Water'} });
    const prepared = await command(owner.actor, { type:'offer.prepare',departureId:trip.id,householdId:household.householdId,childIds,ownerNote:'' });
    const offerId = prepared.offerId!;
    await trips.recordManualDelivery(owner.actor, {type:'delivery.record_sent',operationId:randomUUID(),expectedRevision:(await trips.read(owner.actor)).revision,
      offerId,sentAt:db.clock.now().toISOString()}, 'Native test only');
    return (await trips.read(parent.actor)).offers.find(offer => offer.id === offerId)!;
  }
  const prior = await offerFor(0,[children[0]!]);
  const accept = (offer: typeof prior) => command(parent.actor,{type:'offer.accept',offerId:offer.id,quoteId:offer.quoteId,acceptedDate:offer.snapshot.date,pickupHubId:offer.snapshot.pickupHubId});
  await accept(prior);
  await command(owner.actor,{type:'cash.record_received',offerId:prior.id,amountMinor:15000,receiptReference:'fixture-cash'});
  await command(parent.actor,{type:'booking.cancel',offerId:prior.id,childIds:[children[0]],reason:'parent'});
  const offer = await offerFor(7,children);
  let snapshot: VerifiedTripInvoice;
  const issuer = {
    issue: vi.fn(async (order: TripInvoiceOrder, persist?: TripInvoiceCheckpoint) => {
      await persist?.('customer','cus_fixture'); await persist?.('invoice','in_fixture');
      expect(order.email).toBe(parent.email);
      expect(order.lines.map(line => line.amountMinor)).toEqual([9500,10000]);
      expect(order.lines.every(line => line.description.includes(offer.snapshot.date) && !line.description.includes('Private child'))).toBe(true);
      snapshot = { id:'in_fixture',object:'invoice',livemode:false,currency:'usd',customer:'cus_fixture',customer_email:order.email,status:'open',
        collection_method:'send_invoice',amount_due:19500,amount_paid:0,amount_remaining:19500,amount_paid_off_stripe:0,total:19500,starting_balance:0,
        hosted_invoice_url:'https://invoice.stripe.com/i/fixture',metadata:{fishing_workspace_id:order.workspaceId,fishing_household_id:order.householdId,
          fishing_offer_id:order.offerId,fishing_quote_id:order.quoteId,fishing_order_id:order.id},payments:[] };
      return structuredClone(snapshot);
    }),
    recover: vi.fn<()=>Promise<TripInvoiceRecovery>>(),
    send: vi.fn(async (id: string, orderId: string) => {
      const saved = (await trips.read(owner.actor)).offers.find(item => item.id === offer.id)!;
      expect(saved.invoice?.id).toBe(id); expect(saved.cardOrder?.id).toBe(orderId);
    }),
  };
  const provider = { lookup: vi.fn(async () => structuredClone(snapshot)) };
  const service = new TripPurchases(trips,issuer,provider);
  const buy = { action:'purchase' as const, offerId:offer.id,quoteId:offer.quoteId,expectedAmountMinor:19500 };
  await expect(service.execute(parent.actor,buy)).rejects.toMatchObject({code:'CONFLICT'});
  await accept(offer);
  await command(parent.actor,{type:'offer.apply_credit',offerId:offer.id,amountMinor:5500});
  const stranger = await db.account();
  await expect(service.execute(stranger.actor,buy)).rejects.toMatchObject({code:'NOT_FOUND'});
  await expect(service.execute(owner.actor,buy)).rejects.toMatchObject({code:'NOT_FOUND'});
  await expect(service.execute(parent.actor,{...buy,expectedAmountMinor:1})).rejects.toMatchObject({code:'CONFLICT'});
  expect(tripPurchaseSchema.safeParse({...buy,email:'another@example.invalid'}).success).toBe(false);
  expect(issuer.issue).not.toHaveBeenCalled();
  const recover = {action:'recover' as const,offerId:offer.id,quoteId:offer.quoteId};
  const movePastReplayWindow = () => trips.withFamilyPurchase(parent.actor,offer.id,offer.quoteId,(_state,target,_email,now) => {
    target.cardOrder!.startedAt=new Date(now.getTime()-25*3600000).toISOString();
    return {changed:true,value:null};
  });
  issuer.issue.mockRejectedValueOnce(Error('customer creation interrupted'));
  await expect(service.execute(parent.actor,buy)).rejects.toThrow('customer creation interrupted');
  await expect(service.execute(parent.actor,recover)).rejects.toMatchObject({code:'NOT_FOUND'});
  await expect(service.execute(owner.actor,recover)).rejects.toMatchObject({code:'CONFLICT'});
  await movePastReplayWindow();
  await expect(service.execute(parent.actor,buy)).rejects.toMatchObject({code:'CONFLICT'});
  await expect(service.execute(owner.actor,recover)).resolves.toEqual({status:'closed_empty'});
  expect(issuer.recover).not.toHaveBeenCalled();
  issuer.issue.mockImplementationOnce(async (_order,persist) => {
    await persist?.('customer','cus_fixture'); throw Error('lost invoice creation response');
  });
  await expect(service.execute(parent.actor,buy)).rejects.toThrow('lost invoice creation response');
  issuer.recover.mockResolvedValueOnce({status:'draft',invoiceId:'in_orphan'});
  await expect(service.execute(owner.actor,recover)).resolves.toEqual({status:'draft_review'});
  expect((await trips.read(owner.actor)).offers.find(row=>row.id===offer.id)?.cardOrder?.providerInvoiceId).toBe('in_orphan');
  expect((await trips.read(parent.actor)).offers.find(row=>row.id===offer.id)?.cardOrder?.providerInvoiceId).toBeUndefined();
  await movePastReplayWindow();
  issuer.recover.mockResolvedValueOnce({status:'none'});
  await expect(service.execute(owner.actor,recover)).resolves.toEqual({status:'closed_empty'});
  issuer.issue.mockClear();
  const assemble = issuer.issue.getMockImplementation()!;
  issuer.issue.mockImplementationOnce(async (order,persist) => {
    await assemble(order,persist); throw Error('lost finalize acknowledgement');
  });
  await expect(service.execute(parent.actor,buy)).rejects.toThrow('lost finalize acknowledgement');
  issuer.recover.mockResolvedValueOnce({status:'invoice',invoice:{...snapshot!,metadata:{...snapshot!.metadata,fishing_quote_id:randomUUID()}}});
  await expect(service.execute(owner.actor,recover)).rejects.toMatchObject({code:'FORBIDDEN'});
  issuer.recover.mockResolvedValueOnce({status:'invoice',invoice:snapshot!});
  await expect(service.execute(owner.actor,recover)).resolves.toEqual({status:'recovered'});
  const openState = await trips.read(owner.actor);
  const mixed = applyTripCommand(openState,{role:'owner',accountId:owner.actor.id},{type:'cash.record_received',operationId:randomUUID(),
    expectedRevision:openState.revision,offerId:offer.id,receiptReference:'actual-cash-fixture',amountMinor:1000},{now:db.clock.now(),newId:randomUUID}).state;
  expect(mixed.receipts.find(row=>row.paymentKey==='cash:actual-cash-fixture')?.amountMinor).toBe(1000);
  const forFamily = () => projectTripState(mixed,{role:'parent',accountId:parent.actor.id,householdId:household.householdId!}).offers.find(row=>row.id===offer.id)!.invoice;
  expect(forFamily()?.url).toBe('');
  expect(mixed.offers.find(row=>row.id===offer.id)!.invoice!.url).toBe(snapshot!.hosted_invoice_url);
  // The owner/provider reconciliation path alone updates this saved provider fact.
  mixed.offers.find(row=>row.id===offer.id)!.invoice!.verifiedRemainingMinor=18500;
  expect(forFamily()?.url).toBe(snapshot!.hosted_invoice_url);
  issuer.send.mockRejectedValueOnce(Error('lost acknowledgement'));
  await expect(service.execute(parent.actor,buy)).rejects.toThrow('lost acknowledgement');
  await expect(command(parent.actor,{type:'offer.apply_credit',offerId:offer.id,amountMinor:1000})).rejects.toMatchObject({code:'CONFLICT'});
  await expect(service.execute(parent.actor,buy)).resolves.toEqual({status:'sent'});
  await expect(service.execute(parent.actor,buy)).resolves.toEqual({status:'sent'});
  expect(issuer.issue).toHaveBeenCalledTimes(1);
  expect(issuer.send).toHaveBeenCalledTimes(2);
  expect(issuer.send.mock.calls[0]).toEqual(issuer.send.mock.calls[1]);
  expect((await trips.read(parent.actor)).offers.find(item => item.id === offer.id)!.children.every(child=>child.status==='held')).toBe(true);
  const secret = 'whsec_fixture_only', hook = new TripPurchaseWebhook(trips,provider,secret,'acct_fixture',false);
  const at = Math.floor(db.clock.now().getTime()/1000);
  const payload = JSON.stringify({id:'evt_fixture',type:'invoice.paid',livemode:false,data:{object:{object:'invoice',id:'in_fixture',metadata:snapshot!.metadata}}});
  function event(stamp: number, key: string) {
    const signed = createHmac('sha256',key).update(stamp+'.'+payload).digest('hex');
    return new Request(db.origin+'/api/individual-trips/stripe-webhook',{method:'POST',headers:{'content-type':'application/json','stripe-signature':`t=${stamp},v1=${signed}`},body:payload});
  }
  await expect(hook.handle(event(at,'other'))).rejects.toMatchObject({code:'FORBIDDEN'});
  await expect(hook.handle(event(at-301,secret))).rejects.toMatchObject({code:'FORBIDDEN'});
  expect(provider.lookup).not.toHaveBeenCalled();
  // Even an authenticated event cannot turn an open, unpaid provider invoice into a booking.
  expect((await hook.handle(event(at,secret))).status).toBe(204);
  expect((await trips.read(parent.actor)).receipts.filter(row=>row.offerId===offer.id)).toHaveLength(0);
  snapshot = { ...snapshot!, status:'paid',amount_paid:19500,amount_remaining:0,payments:[{id:'inpay_fixture',object:'invoice_payment',invoice:'in_fixture',
    status:'paid',amount_paid:19500,currency:'usd',livemode:false,payment:{type:'payment_intent',payment_intent:'pi_fixture'},status_transitions:{paid_at:at}}]};
  expect((await hook.handle(event(at,secret))).status).toBe(204);
  const first = await trips.read(parent.actor);
  await hook.handle(event(at,secret));
  await service.execute(parent.actor,{action:'refresh',offerId:offer.id,quoteId:offer.quoteId});
  const saved = await trips.read(parent.actor);
  expect(saved.revision).toBe(first.revision);
  expect(saved.receipts.filter(row=>row.offerId===offer.id)).toHaveLength(1);
  expect(saved.offers.find(item=>item.id===offer.id)?.children.map(child=>child.status)).toEqual(['confirmed','confirmed']);
  expect((await trips.read(owner.actor)).offers.find(item=>item.id===offer.id)?.invoice?.status).toBe('paid');
});
