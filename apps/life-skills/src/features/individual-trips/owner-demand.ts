import { TRIP_TIME_ZONE, currentTripWhatsAppConsent, normalizeTripPhone, type TripKind, type TripOwnerContact, type TripState } from './contract.ts';
import { departureCapacity } from './engine.ts';
import { departureMeetings } from './trip-meetings.ts';

export function tripDate(value: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TRIP_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value));
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-');
}
export function ownerSundayDates(state: TripState): string[] {
  return [...new Set([...state.households.flatMap(family => family.availability.filter(request => request.status === 'interested').flatMap(request => request.options.map(option => option.date))), ...state.departures.map(item => tripDate(item.departureAt))])].sort();
}
export type OwnerDemandRow = { householdId: string; childId: string; childName: string; age: number; guardianName: string; pickupAreas: string[]; selections: ('all' | 'any')[]; activeInterest: boolean; offers: { departureId: string; paid: boolean }[] };
export function ownerDemandRows(state: TripState, date: string, kind: TripKind): OwnerDemandRow[] {
  const rows: OwnerDemandRow[] = [];
  for (const family of state.households) for (const child of family.children) {
    const requests = family.availability.filter(request => request.status === 'interested' && request.childId === child.id && request.options.some(option => option.date === date && option.kind === kind));
    if (!requests.length) continue;
    const activeInterest = requests.some(request => {
      const accepted = state.offers.filter(offer => offer.householdId === family.id && offer.acceptedAt && offer.children.some(item => item.childId === child.id && item.status !== 'cancelled' && item.requestGroupIds.includes(request.id)));
      return !(request.selection === 'any' && accepted.length) && !accepted.some(offer => offer.snapshot.date === date && offer.snapshot.kind === kind);
    });
    const offers = state.offers.filter(offer => offer.householdId === family.id && offer.snapshot.date === date && offer.snapshot.kind === kind).flatMap(offer => offer.children.filter(item => item.childId === child.id && item.status !== 'cancelled').map(item => ({ departureId: offer.departureId, paid: item.status === 'confirmed' && offer.acceptedAt !== null && state.allocations.filter(allocation => allocation.offerId === offer.id && allocation.childId === child.id).reduce((sum, allocation) => sum + allocation.amountMinor, 0) >= item.amountMinor })));
    rows.push({ householdId: family.id, childId: child.id, childName: child.name, age: child.age, guardianName: family.profile.guardianName,
      pickupAreas: [...new Set(requests.flatMap(request => request.options.filter(option => option.date === date && option.kind === kind).flatMap(option => {
        const selected = (option.meetingChoices ?? []).flatMap(choice => {
          const departure = state.departures.find(d => d.id === choice.departureId);
          const point = departure && departureMeetings(departure).find(m => m.id === choice.meetingId);
          return point ? [point.label] : [];
        });
        return [...option.pickupAreas,...selected];
      })))], selections: [...new Set(requests.map(request => request.selection))], activeInterest, offers });
  }
  return rows.sort((a, b) => a.guardianName.localeCompare(b.guardianName) || a.childName.localeCompare(b.childName));
}
export function matchingSundayDepartures(state: TripState, date: string, kind: TripKind) {
  return state.departures.filter(item => item.kind === kind && tripDate(item.departureAt) === date).map(item => ({ item, capacity: departureCapacity(state, item) }));
}
export function drivingDraft(state: TripState, input: { date: string; kind: TripKind; householdId: string; meetup: string; locale: 'en' | 'he' }): string | null {
  const family = state.households.find(item => item.id === input.householdId), meetup = input.meetup.trim();
  const children = ownerDemandRows(state, input.date, input.kind).filter(item => item.householdId === input.householdId && (item.activeInterest || item.offers.length));
  if (!family || !children.length || !meetup || meetup.length > 160) return null;
  const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const names = children.map(child => clean(child.childName)).join(', '), parent = clean(family.profile.guardianName), place = clean(meetup);
  const date = new Intl.DateTimeFormat(input.locale === 'he' ? 'he-IL' : 'en-US', { timeZone: TRIP_TIME_ZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(input.date + 'T17:00:00Z'));
  return input.locale === 'he'
    ? `שלום ${parent}, לגבי הבקשה עבור ${names} ל${input.kind === 'keys' ? 'טיול בפלורידה קיז' : 'טיול דיג מקומי'} ב${date}: האם יתאים לכם להסיע את ילדיכם לנקודת המפגש המוצעת ב${place}? זאת אפשרות בלבד; אין צורך להסכים אם זה לא מתאים. נא אשרו מה מתאים לכם, ונתאם את פרטי האיסוף לפני שינוי כלשהו. ההודעה הזאת אינה מאשרת טיול או משנה את הבקשה שלכם.\nהרב שלמה · Fishing Academy`
    : `Hi ${parent}, about the request for ${names} for ${input.kind === 'keys' ? 'Florida Keys fishing' : 'local fishing'} on ${date}: would bringing your own child or children to the proposed meetup at ${place} work for you? This is optional; please tell me if it would not work. We will agree on pickup details before making any change. This message does not confirm a trip or change your request.\nRabbi Shlomo · Fishing Academy`;
}
/** Missing, stale or legacy consent can produce a private preview, never a
 * pre-addressed external draft. No send, receipt or booking is recorded. */
export function drivingDraftLink(state: TripState, contacts: TripOwnerContact[] | undefined, householdId: string, text: string | null): string | null {
  const family = state.households.find(item => item.id === householdId), contact = contacts?.find(item => item.householdId === householdId);
  if (!text || !family || !contact?.eligibleParent || !contact.whatsappAllowed || !currentTripWhatsAppConsent(family) || !contact.phoneE164 || contact.phoneE164 !== normalizeTripPhone(family.profile.phone)) return null;
  const link = new URL('https://wa.me/' + contact.phoneE164.slice(1)); link.searchParams.set('text', text); return link.href;
}
