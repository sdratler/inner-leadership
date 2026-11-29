import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import { blindEmail } from '../identity/crypto.ts';
import type { Actor } from '../identity/types.ts';
import { dueMinor } from './engine.ts';
import type { IndividualTripStore } from './store.ts';
import type { TripInvoiceIssuer } from './invoice-issuer.ts';
import type { TripInvoiceProvider } from './invoice-provider.ts';
import { attachPurchaseInvoice, buildInvoiceOrder, cardOrderPayable } from './purchase-ledger.ts';

const target = { offerId: z.uuid(), quoteId: z.uuid() };
export const tripPurchaseSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('purchase'), ...target, expectedAmountMinor: z.number().int().positive().max(100_000_000) }),
  z.strictObject({ action: z.literal('refresh'), ...target }),
]);
type PurchaseInput = z.infer<typeof tripPurchaseSchema>;
const replayWindowMs = 23 * 60 * 60 * 1000;
function withinReplayWindow(started: string, now: Date) {
  const age = now.getTime() - Date.parse(started);
  if (!Number.isFinite(age) || age < 0 || age >= replayWindowMs) throw new AppError('CONFLICT');
}
export class TripPurchases {
  constructor(private readonly trips: IndividualTripStore, private readonly issuer: TripInvoiceIssuer, private readonly provider: TripInvoiceProvider) {}

  async execute(actor: Actor, input: PurchaseInput): Promise<{ status: string }> {
    const { offerId, quoteId } = input;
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
      if (!cardOrderPayable(offer, now) || dueMinor(state, offer) !== input.expectedAmountMinor ||
        (offer.invoice && (!offer.cardOrder || offer.invoice.status !== 'open'))) throw new AppError('CONFLICT');
      const existing = offer.cardOrder;
      if (existing && existing.emailBlind !== emailBlind) throw new AppError('CONFLICT');
      offer.cardOrder ??= { id: randomUUID(), startedAt: now.toISOString(), emailBlind };
      if (!offer.invoice) withinReplayWindow(offer.cardOrder.startedAt, now);
      return { changed: !existing, value: { order: buildInvoiceOrder(state, offer, workspace, email), invoiceId: offer.invoice?.id, sent: Boolean(offer.cardOrder.sentAt) } };
    });
    if (plan.sent) return { status: 'sent' };
    const order = plan.order;
    let invoiceId = plan.invoiceId;
    if (!invoiceId) {
      const invoice = await this.issuer.issue(order);
      invoiceId = await this.trips.withFamilyPurchase(actor, offerId, quoteId, (state, offer) => {
        // Recover the issued invoice even if a cancellation arrived during the
        // provider call. Delivery independently rechecks current eligibility.
        if (offer.cardOrder?.id !== order.id || invoice.metadata.fishing_order_id !== order.id ||
          blindEmail(invoice.customer_email, emailKey) !== blindEmail(order.email, emailKey)) throw new AppError('CONFLICT');
        const changed = attachPurchaseInvoice(state, offer, invoice, workspace, blindEmail(order.email, emailKey));
        return { changed, value: invoice.id };
      });
    }
    const attachedId = invoiceId;
    const send = await this.trips.withFamilyPurchase(actor, offerId, quoteId, (state, offer, email, now) => {
      if (offer.cardOrder?.id !== order.id || offer.invoice?.id !== attachedId || offer.invoice.status !== 'open' ||
        offer.cardOrder.emailBlind !== blindEmail(email, emailKey) || offer.invoice.amountMinor !== dueMinor(state, offer) || !cardOrderPayable(offer, now)) throw new AppError('CONFLICT');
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
