import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import { blindEmail } from '../identity/crypto.ts';
import type { Actor } from '../identity/types.ts';
import { closeUnissuedCardOrder, dueMinor } from './engine.ts';
import type { IndividualTripStore } from './store.ts';
import type { TripInvoiceIssuer } from './invoice-issuer.ts';
import type { TripInvoiceProvider } from './invoice-provider.ts';
import { attachPurchaseInvoice, buildInvoiceOrder, cardOrderPayable } from './purchase-ledger.ts';

const target = { offerId: z.uuid(), quoteId: z.uuid() };
export const tripPurchaseSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('purchase'), ...target, expectedAmountMinor: z.number().int().positive().max(100_000_000) }),
  z.strictObject({ action: z.literal('refresh'), ...target }),
  z.strictObject({ action: z.literal('recover'), ...target }),
]);
type PurchaseInput = z.infer<typeof tripPurchaseSchema>;
const replayWindowMs = 23 * 60 * 60 * 1000;
function withinReplayWindow(started: string, now: Date) {
  const age = now.getTime() - Date.parse(started);
  if (!Number.isFinite(age) || age < 0 || age >= replayWindowMs) throw new AppError('CONFLICT');
}
export class TripPurchases {
  constructor(private readonly trips: IndividualTripStore, private readonly issuer: TripInvoiceIssuer, private readonly provider: TripInvoiceProvider) {}

  private async recover(actor: Actor, offerId: string, quoteId: string) {
    const workspace = this.trips.config.workspaceId, emailKey = this.trips.identity.lookupKey;
    const plan = await this.trips.withOwnerPurchase(actor,offerId,quoteId,(state,offer,email) => {
      if (offer.cardOrder?.journalVersion !== 1 || !offer.cardOrder.selection) throw new AppError('CONFLICT');
      const journal = offer.cardOrder;
      return { changed:false, value:{order:buildInvoiceOrder(state,offer,workspace,email), customer:journal.providerCustomerId,
        invoice:journal.providerInvoiceId, attached:offer.invoice?.id} };
    });
    if (plan.attached) {
      await this.trips.settlePurchase(await this.provider.lookup(plan.attached));
      return {status:'checked'};
    }
    if (!this.issuer.recover) throw new AppError('UNAVAILABLE');
    const found = plan.customer ? await this.issuer.recover(plan.order,plan.customer,plan.invoice) : {status:'none' as const};
    const status = await this.trips.withOwnerPurchase(actor,offerId,quoteId,(state,offer,_email,now) => {
      const journal = offer.cardOrder;
      if (journal?.id !== plan.order.id || offer.invoice || journal.providerCustomerId !== plan.customer || journal.providerInvoiceId !== plan.invoice) throw new AppError('CONFLICT');
      if (found.status === 'none') {
        // Creation is barred at hour 23. An additional hour lets all bounded
        // in-flight provider calls finish before releasing any held seats.
        if (now.getTime() < Date.parse(journal.startedAt) + 24 * 3600_000) throw new AppError('CONFLICT');
        closeUnissuedCardOrder(state,offer,actor.id,{now,newId:randomUUID});
        return {changed:true,value:'closed_empty'};
      }
      if (found.status === 'draft') {
        journal.providerInvoiceId = found.invoiceId;
        return {changed:plan.invoice !== found.invoiceId,value:'draft_review'};
      }
      const verified = found.invoice;
      if (!plan.customer || verified.customer !== plan.customer) throw new AppError('CONFLICT');
      attachPurchaseInvoice(state,offer,verified,workspace,blindEmail(verified.customer_email,emailKey),true);
      journal.providerInvoiceId = verified.id;
      return {changed:true,value:'recovered'};
    });
    if (found.status === 'invoice') await this.trips.settlePurchase(found.invoice);
    return {status};
  }

  async execute(actor: Actor, input: PurchaseInput): Promise<{ status: string }> {
    const { offerId, quoteId } = input;
    if (input.action === 'recover') return this.recover(actor,offerId,quoteId);
    if (input.action === 'refresh') {
      const invoiceId = await this.trips.withFamilyPurchase(actor, offerId, quoteId, (_state, offer) => {
        if (!offer.cardOrder || !offer.invoice) throw new AppError('NOT_FOUND');
        return { changed: false, value: offer.invoice.id };
      });
      await this.trips.settlePurchase(await this.provider.lookup(invoiceId));
      return { status: 'checked' };
    }
    const workspace = this.trips.config.workspaceId, emailKey = this.trips.identity.lookupKey;
    const plan = await this.trips.withFamilyPurchase(actor, offerId, quoteId, (state, offer, email, now) => {
      const emailBlind = blindEmail(email, emailKey);
      if (!cardOrderPayable(offer, now, state) || dueMinor(state, offer) !== input.expectedAmountMinor ||
        (offer.invoice && (!offer.cardOrder || offer.invoice.status !== 'open'))) throw new AppError('CONFLICT');
      const existing = offer.cardOrder;
      if (existing && existing.emailBlind !== emailBlind) throw new AppError('CONFLICT');
      offer.cardOrder ??= { id: randomUUID(), startedAt: now.toISOString(), emailBlind, journalVersion:1 };
      if (!offer.invoice) withinReplayWindow(offer.cardOrder.startedAt, now);
      const order = buildInvoiceOrder(state,offer,workspace,email);
      if (!existing) offer.cardOrder.selection = {email:order.email,lines:structuredClone(order.lines)};
      return { changed: !existing, value: { order, invoiceId: offer.invoice?.id, sent: Boolean(offer.cardOrder.sentAt) } };
    });
    if (plan.sent) return { status: 'sent' };
    const order = plan.order;
    let invoiceId = plan.invoiceId;
    if (!invoiceId) {
      const invoice = await this.issuer.issue(order, async (stage,id) => {
        await this.trips.withFamilyPurchase(actor,offerId,quoteId,(state,offer,email,now) => {
          const journal = offer.cardOrder;
          if (journal?.id !== order.id || journal.emailBlind !== blindEmail(email,emailKey)) throw new AppError('CONFLICT');
          const field = stage === 'customer' ? 'providerCustomerId' : 'providerInvoiceId';
          if (journal[field] && journal[field] !== id) throw new AppError('CONFLICT');
          if (stage === 'customer') {
            withinReplayWindow(journal.startedAt,now);
            if (!cardOrderPayable(offer,now,state)) throw new AppError('CONFLICT');
          } else if (!journal.providerCustomerId) throw new AppError('CONFLICT');
          const changed = !journal[field];
          journal[field] = id;
          return {changed,value:null};
        });
      });
      invoiceId = await this.trips.withFamilyPurchase(actor, offerId, quoteId, (state, offer) => {
        // Recover the issued invoice even if a cancellation arrived during the
        // provider call. Delivery independently rechecks current eligibility.
        if (offer.cardOrder?.id !== order.id || invoice.metadata.fishing_order_id !== order.id ||
          (offer.cardOrder.journalVersion === 1 && (offer.cardOrder.providerCustomerId !== invoice.customer || offer.cardOrder.providerInvoiceId !== invoice.id)) ||
          blindEmail(invoice.customer_email, emailKey) !== blindEmail(order.email, emailKey)) throw new AppError('CONFLICT');
        const changed = attachPurchaseInvoice(state, offer, invoice, workspace, blindEmail(order.email, emailKey));
        return { changed, value: invoice.id };
      });
    }
    const attachedId = invoiceId;
    const send = await this.trips.withFamilyPurchase(actor, offerId, quoteId, (state, offer, email, now) => {
      if (offer.cardOrder?.id !== order.id || offer.invoice?.id !== attachedId || offer.invoice.status !== 'open' ||
        offer.cardOrder.emailBlind !== blindEmail(email, emailKey) || offer.invoice.amountMinor !== dueMinor(state, offer) || !cardOrderPayable(offer, now,state)) throw new AppError('CONFLICT');
      if (offer.cardOrder.sentAt) return { changed: false, value: false };
      const started = offer.cardOrder.sendingAt;
      if (started) withinReplayWindow(started, now);
      offer.cardOrder.sendingAt ??= now.toISOString();
      return { changed: !started, value: true };
    });
    if (send) {
      await this.issuer.send(attachedId, order.id);
      await this.trips.withFamilyPurchase(actor, offerId, quoteId, (_state, offer, _email, now) => {
        if (offer.cardOrder?.id !== order.id || offer.invoice?.id !== attachedId) throw new AppError('CONFLICT');
        const changed = !offer.cardOrder.sentAt;
        offer.cardOrder.sentAt ??= now.toISOString();
        return { changed, value: null };
      });
    }
    return { status: 'sent' };
  }
}
