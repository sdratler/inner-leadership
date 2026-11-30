export const TRIP_WEEK_VERSION = 'JLFA-SEASONAL-PLAN-02-v1' as const;
export type TripWeekPrice = { departureId: string; firstMinor: number; secondMinor: number };
export type TripWeekTerms = {
  cancellationBasis: 'actual_component_paid_value';
  creditTermsAcknowledged: true;
  note: string;
};
export type TripWeek = {
  id: string;
  revision: number;
  title: string;
  startDate: string;
  componentCount: 4 | 5;
  departureIds: string[];
  published: boolean;
  prices: TripWeekPrice[] | null;
  terms: TripWeekTerms | null;
};
export type TripWeekBundle = {
  id: string;
  version: typeof TRIP_WEEK_VERSION;
  quoteId: string;
  householdId: string;
  weekId: string;
  weekRevision: number;
  title: string;
  startDate: string;
  paymentOfferId: string;
  componentOfferIds: string[];
  components: (TripWeekPrice & { offerId: string; date: string })[];
  terms: TripWeekTerms;
  createdAt: string;
};
export type WeekRequestedDate = { departureId: string; date: string; kind: 'local' | 'keys' };
export type TripWeekInterest = {
  id: string;
  weekId: string;
  weekRevision: number;
  title: string;
  startDate: string;
  dates: string[];
  components?: WeekRequestedDate[];
  childIds: string[];
  status: 'interested' | 'withdrawn';
  note: string;
  requestedAt: string;
  history: {
    weekRevision: number;
    dates: string[];
    components?: WeekRequestedDate[];
    childIds: string[];
    status: 'interested' | 'withdrawn';
    note: string;
    replacedAt: string;
  }[];
};
