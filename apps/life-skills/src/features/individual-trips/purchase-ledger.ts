import 'server-only';
import { AppError } from '../../lib/errors.ts';
import { blindEmail } from '../identity/crypto.ts';
import type { TripCommandContext, TripOffer, TripState } from './contract.ts';
import { dueMinor, settleCardPayments, departureCapacity } from './engine.ts';
import { paymentAnchor, paymentOffers } from './week-payment.ts';
import { tripOfferLabel, hasTripVenue, TRIP_CATALOGUE_VERSION } from './catalogue.ts';
import { verifyInvoiceBinding, type VerifiedTripInvoice } from './invoice-provider.ts';
import type { TripInvoiceOrder } from './invoice-issuer.ts';

export function cardOrderPayable(offer: TripOffer, now: Date, state?: TripState): boolean {
  if (offer.snapshot.catalogue?.version === TRIP_CATALOGUE_VERSION && (!hasTripVenue(offer.snapshot) ||
    state && !state.departures.some(departure => departure.id === offer.departureId && hasTripVenue(departure)))) return false;
  if (offer.weekBundleId) {
    if (!state || paymentAnchor(state, offer).id !== offer.id) return false;
    if (!paymentOffers(state, offer).every(component => {
      const departure = state.departures.find(row => row.id === component.departureId);
      if (!departure || !hasTripVenue(departure) || !hasTripVenue(component.snapshot) || !['draft', 'confirmed'].includes(departure.status) || Date.parse(departure.departureAt) <= now.getTime() || !departure.operationalReady || !departure.transport.verified || !departure.pickupHub.permissionConfirmed) return false;
      const capacity = departureCapacity(state, departure);
      return component.acceptedAt && component.deliveryState === 'sent' && !component.expirationRequestedAt && !component.paymentUnknown &&
        !component.children.some(child => child.status === 'cancelled' || child.cancellationReceivedAt || child.status === 'reconciliation_required') &&
        capacity.occupiedPayingChildren <= capacity.maximumPayingChildren && capacity.minimumFeasible;
    })) return false;
  }
  return Boolean(offer.acceptedAt && offer.deliveryState === 'sent' && offer.paymentDeadline && Date.parse(offer.paymentDeadline) > now.getTime()
    && !offer.expirationRequestedAt && !offer.paymentUnknown && ['accepted', 'partially_paid'].includes(offer.status)
    && !offer.children.some(child => child.status !== 'cancelled' && child.cancellationReceivedAt));
}

export function buildInvoiceOrder(state: TripState, offer: TripOffer, workspaceId: string, email: string): TripInvoiceOrder {
  if (!offer.cardOrder || !offer.paymentDeadline) throw new AppError('CONFLICT');
  const base = {id:offer.cardOrder.id, workspaceId, householdId:offer.householdId, offerId:offer.id, quoteId:offer.quoteId, dueAt:offer.paymentDeadline};
  if (offer.cardOrder.selection) return {...base, ...structuredClone(offer.cardOrder.selection)};
  if (paymentAnchor(state, offer).id !== offer.id) throw new AppError('CONFLICT');
  const lines = paymentOffers(state, offer).flatMap(component => component.children.flatMap((child, index) => {
    if (child.status === 'cancelled') return [];
    const allocated = state.allocations.filter(row => row.offerId === component.id && row.childId === child.childId)
      .reduce((total, row) => total + row.amountMinor, 0);
    const amountMinor = Math.max(0, child.amountMinor - allocated);
    const fare = child.fareTier === 'first' ? 'First child' : child.fareTier === 'sibling' ? 'Sibling fare' : 'Child ' + (index + 1);
    const description = tripOfferLabel(component, 'en') + ' · ' + component.snapshot.date + ' · ' + fare + (component.weekBundleId ? ' · Week allocation' : '') + (allocated ? ' (remaining balance)' : '');
    return amountMinor ? [{ description, amountMinor }] : [];
  }));
  if (!lines.length || lines.reduce((total, line) => total + line.amountMinor, 0) !== dueMinor(state, offer)) throw new AppError('CONFLICT');
  return {...base, email, lines};
}

export function attachPurchaseInvoice(state: TripState, offer: TripOffer, invoice: VerifiedTripInvoice, workspaceId: string, emailBlind: string, recovery = false) {
  verifyInvoiceBinding(invoice, offer, workspaceId);
  const order = offer.cardOrder, total = order?.selection?.lines.reduce((sum, line) => sum + line.amountMinor, 0) ?? dueMinor(state,offer);
  if (!order || order.emailBlind !== emailBlind || invoice.metadata.fishing_order_id !== order.id ||
    (order.providerCustomerId && order.providerCustomerId !== invoice.customer) || (order.providerInvoiceId && order.providerInvoiceId !== invoice.id)
    || (recovery ? invoice.status === 'draft' : (invoice.status !== 'open' || invoice.amount_paid !== 0))
    || (!invoice.hosted_invoice_url && invoice.status === 'open') || invoice.amount_due !== total
    || state.offers.some(other => other.id !== offer.id && other.invoice?.id === invoice.id)) throw new AppError('CONFLICT');
  const url = invoice.hosted_invoice_url ? new URL(invoice.hosted_invoice_url) : null;
  if (url && (url.protocol !== 'https:' || url.hostname !== 'invoice.stripe.com' || url.username || url.password || url.port || url.hash)) throw new AppError('CONFLICT');
  if (offer.invoice && offer.invoice.id !== invoice.id) throw new AppError('CONFLICT');
  if (offer.invoice) return false;
  offer.invoice = { id: invoice.id, url: url?.href ?? '', amountMinor: invoice.amount_due, verifiedRemainingMinor:invoice.amount_remaining, customerId: invoice.customer,
    customerEmailBlind: emailBlind, status: 'open', allPaymentsReconciled: false };
  return true;
}

export function settlePurchaseInvoice(state: TripState, offer: TripOffer, invoice: VerifiedTripInvoice, workspaceId: string,
  lookupKey: Buffer, context: TripCommandContext): boolean {
  verifyInvoiceBinding(invoice, offer, workspaceId);
  if (!offer.cardOrder || invoice.metadata.fishing_order_id !== offer.cardOrder.id || !offer.invoice || offer.invoice.id !== invoice.id || offer.invoice.customerId !== invoice.customer ||
    offer.invoice.customerEmailBlind !== blindEmail(invoice.customer_email, lookupKey) || offer.invoice.amountMinor !== invoice.amount_due) throw new AppError('CONFLICT');
  // Off-Stripe money must be matched to a genuine existing cash receipt by the
  // owner. A closed status alone cannot create a card or cash receipt.
  if (invoice.status === 'draft' || invoice.amount_paid_off_stripe !== 0) throw new AppError('CONFLICT');
  const payments = invoice.payments.filter(payment => payment.status === 'paid').map(payment => {
    if (payment.payment.type !== 'payment_intent' || !payment.payment.payment_intent || !payment.status_transitions.paid_at || !payment.amount_paid) throw new AppError('CONFLICT');
    return { id: payment.id, amountMinor: payment.amount_paid, receivedAt: new Date(payment.status_transitions.paid_at * 1000).toISOString() };
  });
  if (payments.reduce((total, payment) => total + payment.amountMinor, 0) !== invoice.amount_paid) throw new AppError('CONFLICT');
  const changed = settleCardPayments(state, offer, payments, invoice.status, context);
  const previous = offer.invoice.verifiedRemainingMinor ?? offer.invoice.amountMinor;
  if (invoice.amount_remaining < previous) {
    offer.invoice.verifiedRemainingMinor = invoice.amount_remaining;
    return true;
  }
  return changed;
}
