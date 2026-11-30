import { AppError } from '../../lib/errors.ts';
import type { TripOffer, TripState } from './contract.ts';
import type { TripWeekBundle } from './week-contract.ts';

/** References are native, immutable and same-household; never email matching. */
export function offerWeekBundle(state: TripState, offer: TripOffer): TripWeekBundle | null {
  if (!offer.weekBundleId) return null;
  const bundle = state.weekBundles?.find(
    (row) =>
      row.id === offer.weekBundleId &&
      row.householdId === offer.householdId &&
      row.componentOfferIds.includes(offer.id),
  );
  if (!bundle) throw new AppError('CONFLICT');
  return bundle;
}
export function bundleOffers(state: TripState, offer: TripOffer): TripOffer[] {
  const bundle = offerWeekBundle(state, offer);
  if (!bundle) return [offer];
  const offers = bundle.componentOfferIds.map((id) =>
    state.offers.find(
      (row) => row.id === id && row.householdId === bundle.householdId && row.weekBundleId === bundle.id,
    ),
  );
  if (
    offers.length < 4 ||
    offers.length > 5 ||
    new Set(bundle.componentOfferIds).size !== offers.length ||
    offers.some((row) => !row) ||
    bundle.components.length !== offers.length
  )
    throw new AppError('CONFLICT');
  const anchor = offers.find((row) => row!.id === bundle.paymentOfferId);
  if (!anchor || anchor.quoteId !== bundle.quoteId) throw new AppError('CONFLICT');
  for (const offer of offers) {
    const component = bundle.components.find(
      (row) => row.offerId === offer!.id && row.departureId === offer!.departureId && row.date === offer!.snapshot.date,
    );
    if (
      !component ||
      offer!.children.some(
        (child) => child.amountMinor !== (child.fareTier === 'first' ? component.firstMinor : component.secondMinor),
      )
    )
      throw new AppError('CONFLICT');
  }
  return offers as TripOffer[];
}
export function paymentAnchor(state: TripState, offer: TripOffer): TripOffer {
  const bundle = offerWeekBundle(state, offer);
  return bundle
    ? (bundleOffers(state, offer).find((row) => row.id === bundle.paymentOfferId) ??
        (() => {
          throw new AppError('CONFLICT');
        })())
    : offer;
}
/** Only the anchor may create the one hosted purchase for the whole week. */
export function paymentOffers(state: TripState, offer: TripOffer): TripOffer[] {
  return offer.weekBundleId && paymentAnchor(state, offer).id === offer.id ? bundleOffers(state, offer) : [offer];
}
