'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState, type ReactNode, type ReactElement } from 'react';
import { TripScenarioCalculator } from './trip-scenario-calculator.tsx';
import { Check, ChildFields, Field, SaveForm, get, list, readChild, yes, type Translate } from './family-fields.tsx';
import Image from 'next/image';
import { TRIP_TIME_ZONE, isCurrentTripChildEligible, currentTripWhatsAppConsent, normalizeTripPhone, type TripOwnerContact, type TripAvailability, type TripChild, type TripCommand, type TripDeparture, type TripHousehold, type TripOffer, type TripProfile, type TripSeasonalInterest, type TripState } from './contract.ts';
import { departureCapacity, householdCreditMinor, dueMinor } from './engine.ts';
import styles from './workspace.module.css';
import { TripIntakeForm, ReviewIntakes, type PendingIntakes } from './intake-form.tsx';
import { isTripSiteCaller,tripSiteOwnerLoginHref } from './site-chat-contract.ts';
import { accountAction } from '../identity/client.ts';
import { OwnerSundayDemand } from './owner-demand.tsx';
import { ParentTripsDashboard, ParentStatusLabel } from './parent-dashboard.tsx';
import { childCalendarStatus,parentOfferPayable,parentOfferAcceptable } from './parent-model.ts';
import { departureMeetings } from './trip-meetings.ts';
import { tripOfferLabel,tripSeasonLabel,standardTripDescription,STANDARD_CATALOGUE_ID,STANDARD_TRIP_PRICES } from './catalogue.ts';
import type { TripWeekBundle } from './week-contract.ts';
import { paymentOffers } from './week-payment.ts';

type Locale = 'en' | 'he';
type CommandInput = { [K in TripCommand['type']]: Omit<Extract<TripCommand, { type: K }>, 'operationId' | 'expectedRevision'> }[TripCommand['type']];
type Capabilities = { stripeLookup: boolean; cardPurchase?: boolean; mailAdmission: boolean; ownerChat: boolean; siteChat?: boolean };
type Snapshot = { role: 'owner' | 'parent'; state: TripState; capabilities: Capabilities; contacts?: TripOwnerContact[]; observedAt: string };
type Pending = { url: string; body: Record<string, unknown>; preauth: boolean };
type Submit = (command: CommandInput, adultConfirmed?: true) => Promise<void>;
const selected = (form: FormData, name: string) => form.getAll(name).map(String);
function dollars(value: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error('INVALID_REQUEST');
  const [whole, cents = ''] = value.split('.'); return Number(whole) * 100 + Number(cents.padEnd(2, '0'));
}
function localTime(value: string, seconds = false) {
  if (!value) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TRIP_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
  const part = (name: string) => parts.find(item => item.type === name)!.value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}${seconds ? ':' + part('second') : ''}`;
}
/** Interpret an owner-entered wall time in New York, regardless of the browser's
 * time zone. Reject nonexistent DST wall times instead of silently moving them. */
function easternInstant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) throw new Error('INVALID_REQUEST');
  const normalized = value.length === 16 ? value + ':00' : value;
  const desired = Date.parse(normalized + 'Z'); let guess = desired;
  for (let pass = 0; pass < 3; pass++) guess += desired - Date.parse(localTime(new Date(guess).toISOString(), true) + 'Z');
  if (localTime(new Date(guess).toISOString(), true) !== normalized) throw new Error('INVALID_REQUEST');
  return new Date(guess).toISOString();
}
function profile(form: FormData): TripProfile {
  return { guardianName: get(form, 'guardianName'), phone: get(form, 'phone'), pickupAreas: list(get(form, 'pickupAreas')), contactConsent: yes(form, 'contactConsent'), marketingConsent: yes(form, 'marketingConsent') };
}
function Status({ value, t }: { value: string; t: Translate }) {
  const labels: Record<string, [string, string]> = {
    draft: ['Planning', 'בתכנון'], confirmed: ['Confirmed', 'מאושר'], completed: ['Completed', 'הושלם'], cancelled: ['Cancelled', 'בוטל'],
    interested: ['Interest saved', 'ההתעניינות נשמרה'], withdrawn: ['Withdrawn', 'נמשכה'], pending_delivery: ['Awaiting delivery', 'ממתין למסירה'],
    offered: ['Offer sent', 'ההצעה נשלחה'], accepted: ['Accepted · payment due', 'התקבל · ממתין לתשלום'], partially_paid: ['Partly paid', 'שולם חלקית'],
    reconciliation_required: ['Review required', 'נדרשת בדיקה'], expired: ['Expired', 'פג תוקף'], held: ['Place on hold', 'מקום בהמתנה'],
    sent: ['Sent', 'נשלח'], unknown: ['Outcome unknown', 'התוצאה אינה ידועה'], open: ['Payment due', 'ממתין לתשלום'], paid: ['Paid', 'שולם'],
    void: ['Invoice voided', 'החשבונית בוטלה'], uncollectible: ['Uncollectible · still requires closure', 'סומנה כלא ניתנת לגבייה · עדיין נדרשת סגירה'], allocated: ['Allocated', 'שויך'],
  };
  const label = labels[value]; return <span className={styles.badge}>{label ? t(...label) : value}</span>;
}

const OwnerCatalogue = dynamic(() => import('./owner-catalogue.tsx'));

export function IndividualTripsWorkspace({ locale, mode, recognition, seasonalOwnerPanel }: { locale: Locale; mode: 'parent' | 'owner'; recognition?: ReactElement<{childId?:string;departureId?:string}>; seasonalOwnerPanel?: boolean }) {
  const t: Translate = (en, he) => locale === 'he' ? he : en;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [access, setAccess] = useState<'loading' | 'ready' | 'anonymous' | 'join' | 'unavailable' | 'wrong_role'>('loading');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [problem, setProblem] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [needsRefresh,setNeedsRefresh]=useState(false);
  const [pending, setPending] = useState<Pending | null>(null), pendingRef = useRef<Pending | null>(null);
  const privacyEpoch = useRef(0);
  const posting = useRef(false);
  const [editingChild, setEditingChild] = useState<string | null>(null), [editingDeparture, setEditingDeparture] = useState<string | null>(null);
  const [requestDate,setRequestDate]=useState('');
  const [editingRequest, setEditingRequest] = useState<string | null>(null), [editingSeason, setEditingSeason] = useState<string | null>(null);
  const [chatCaller,setChatCaller]=useState('');
  useEffect(()=>{void Promise.resolve().then(()=>{const hash=new URLSearchParams(window.location.hash.slice(1)),value=hash.get('chatCaller');
    if([...hash.keys()].length===1&&isTripSiteCaller(value))setChatCaller(value);});},[]);
  const authHref=mode==='owner'?tripSiteOwnerLoginHref(locale,chatCaller):`/${locale}/login?next=${encodeURIComponent(`/${locale}/trips`)}`;
  const [submitted,setSubmitted] = useState(false);
  const [intakes,setIntakes] = useState<PendingIntakes|null>(null);
  const [showBlankJoin,setShowBlankJoin] = useState(false);
  const [roleLink,setRoleLink] = useState<string|null>(null);
  const receiptHeading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(submitted)receiptHeading.current?.focus();},[submitted]);
  const resendHref=authHref+'&mode=resend';
  const state = snapshot?.state, household = state?.households[0], disabled = busy || pending !== null || needsRefresh;
  const money = (minor: number) => new Intl.NumberFormat(locale === 'he' ? 'he-IL' : 'en-US', { style: 'currency', currency: 'USD' }).format(minor / 100);
  const dateTime = (value: string | null) => value ? new Intl.DateTimeFormat(locale === 'he' ? 'he-IL' : 'en-US', { timeZone: TRIP_TIME_ZONE, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : t('Not yet set', 'טרם נקבע');
  const kindName = (kind: string) => kind === 'keys' ? t('Florida Keys', 'פלורידה קיז') : t('Local fishing', 'דיג מקומי');
  const showError = (error: unknown) => {
    const code = error instanceof Error ? error.message : '';
    const descriptions: Record<string, string> = {
      CONFLICT: t('This record changed or this action is not available in its current state. Refresh, review the latest details, and submit again.', 'הרשומה השתנתה או שהפעולה אינה זמינה במצבה הנוכחי. רעננו, בדקו את הפרטים העדכניים ושלחו שוב.'),
      INVALID_REQUEST: t('Check the required fields, amounts and New York times, then try again.', 'בדקו את שדות החובה, הסכומים והשעות לפי ניו יורק, ונסו שוב.'),
      UNAUTHENTICATED: t('Your session ended. Sign in again before saving.', 'תוקף הכניסה הסתיים. היכנסו שוב לפני השמירה.'),
      FORBIDDEN: t('This account cannot perform that action.', 'לחשבון זה אין הרשאה לפעולה הזאת.'),
      NOT_FOUND: t('This record is unavailable to your account.', 'הרשומה אינה זמינה לחשבונכם.'),
      RATE_LIMITED: t('Please wait briefly before trying again.', 'המתינו מעט לפני ניסיון נוסף.'),
    };
    setProblem(descriptions[code] ?? t('The service is unavailable. Your entered details remain here.', 'השירות אינו זמין כרגע. הפרטים שהזנתם נשארו כאן.'));
  };
  const reload = useCallback(async () => {
    const epoch = privacyEpoch.current;
    const opts = {cache:'no-store',credentials:'same-origin'} as const;
    const response = await fetch('/api/individual-trips', opts);
    if (epoch !== privacyEpoch.current) return;
    if (response.status === 401) { setSnapshot(null); setIntakes(null); setAccess('anonymous'); return; }
    const body = await response.json();
    if (epoch !== privacyEpoch.current) return;
    if (response.status !== 404 && (!response.ok || body.ok !== true || !body.data?.state)) throw new Error(body.error?.code ?? 'UNAVAILABLE');
    if (response.ok && body.data.role !== mode || response.status === 404 && mode === 'owner') {
      if(response.ok && mode==='parent' && body.data.role==='owner') {
        window.location.replace(`/${locale}/trips/owner`); return;
      }
      setRoleLink(response.ok && body.data.role==='owner' ? `/${locale}/trips/owner` : response.ok && body.data.role==='parent' ? `/${locale}/trips` : null);
      setSnapshot(null); setIntakes(null); setAccess('wrong_role'); return;
    }
    if (mode==='parent') {
      const result=await fetch('/api/individual-trips/intake',opts);
      const saved=await result.json();
      if (epoch!==privacyEpoch.current) return;
      if(result.status===401){setSnapshot(null);setIntakes(null);setAccess('anonymous');return;}
      if(result.status===404||result.status===403){setSnapshot(null);setIntakes(null);setRoleLink(null);setAccess('wrong_role');return;}
      if(!result.ok||saved.ok!==true||!Array.isArray(saved.data?.drafts))throw new Error(saved.error?.code??'UNAVAILABLE');
      setIntakes(saved.data as PendingIntakes);
    }
    setSnapshot(response.ok ? { ...body.data, observedAt: body.serverTime } as Snapshot : null);
    setAccess(response.ok ? 'ready' : 'join'); setNeedsRefresh(false);
  }, [locale,mode]);
  useEffect(() => { let live = true; void Promise.resolve().then(reload).catch(() => { if (live) setAccess('unavailable'); }); return () => { live = false; }; }, [reload]);

  async function signOut() {
    if (busy) return;
    privacyEpoch.current++; setBusy(true); setSigningOut(true); setProblem(''); setMessage('');
    try {
      await accountAction('logout', 'POST', {});
      setSnapshot(null); setAccess('anonymous'); pendingRef.current = null; setPending(null); setNeedsRefresh(false);
      setEditingChild(null); setEditingDeparture(null); setEditingRequest(null); setEditingSeason(null);
      setIntakes(null); setSubmitted(false); setRoleLink(null); setShowBlankJoin(false);
      setMessage(t('You are signed out on this device.', 'יצאתם מהחשבון במכשיר הזה.'));
    } catch {
      setProblem(t('Sign-out could not be confirmed. Try again, or close this window before leaving a shared device.', 'לא ניתן לאשר את היציאה מהחשבון. נסו שוב, או סגרו את החלון לפני עזיבת מכשיר משותף.'));
    } finally { setBusy(false); setSigningOut(false); }
  }

  async function transmit(request: Pending) {
    if (busy || posting.current) return;
    posting.current = true;
    setBusy(true); setProblem(''); setMessage('');
    try {
      const csrfResponse = await fetch(request.preauth ? '/api/identity/csrf' : '/api/identity/session', { cache: 'no-store', credentials: 'same-origin' });
      const csrfBody = await csrfResponse.json(), csrf = csrfBody.data?.csrfToken ?? csrfBody.data?.csrf;
      if (!csrfResponse.ok || typeof csrf !== 'string') throw new Error(csrfBody.error?.code ?? 'UNAUTHENTICATED');
      let response: Response;
      try { response = await fetch(request.url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...(request.preauth?{'X-LS-Locale':locale}:{}) }, body: JSON.stringify(request.body) }); }
      catch {
        pendingRef.current = request; setPending(request);
        setProblem(t('The save result is unknown. Keep this page open and retry this same operation; do not submit a second copy.', 'תוצאת השמירה אינה ידועה. השאירו את הדף פתוח ונסו שוב את אותה פעולה; אין לשלוח עותק נוסף.')); return;
      }
      let body;
      try { body = await response.json(); } catch {
        pendingRef.current = request; setPending(request); setProblem(t('The server response could not be read. Retry the same operation to check its saved result.', 'לא ניתן לקרוא את תשובת השרת. נסו שוב את אותה פעולה כדי לבדוק את תוצאת השמירה.')); return;
      }
      if (!response.ok || body.ok !== true) {
        if (response.status >= 500) { pendingRef.current = request; setPending(request); setProblem(t('The save could not be confirmed. Retry this same operation.', 'לא ניתן לאשר שהשמירה הושלמה. נסו שוב את אותה פעולה.')); return; }
        pendingRef.current = null; setPending(null); throw new Error(body.error?.code ?? 'INVALID_REQUEST');
      }
      pendingRef.current = null; setPending(null);
      if (request.preauth) {
        setSubmitted(true);
      } else {
        try { await reload(); setMessage(body.data?.status === 'draft_review' ? t('Stripe has an unfinished draft. Review the linked draft, then check the order again.', 'ב־Stripe קיימת טיוטה. בדקו את הטיוטה המקושרת ולאחר מכן בדקו שוב את ההזמנה.') :
          body.data?.status === 'closed_empty' ? t('Stripe has no invoice for this order. The payment hold was released.', 'לא קיימת חשבונית ב־Stripe להזמנה זו. ההמתנה לתשלום שוחררה.') :
          t('Saved and reloaded from your account.', 'נשמר ונטען מחדש מהחשבון.')); }
        catch { setMessage(t('The server accepted the save. Refresh to load its latest details before another change.', 'השרת קיבל את השמירה. רעננו כדי לטעון את הפרטים העדכניים לפני שינוי נוסף.')); setNeedsRefresh(true); }
      }
    } catch (error) { showError(error); }
    finally { posting.current = false; setBusy(false); }
  }
  async function command(input: CommandInput, adultConfirmed?: true) {
    if (disabled || pendingRef.current) return;
    await transmit({ url: '/api/individual-trips', preauth: false, body: { command: { ...input, operationId: crypto.randomUUID(), expectedRevision: state?.revision ?? 0 }, ...(adultConfirmed ? { adultConfirmed } : {}) } });
  }
  async function ownerAction(action: Record<string, unknown>) {
    if (disabled || pendingRef.current) return;
    await transmit({ url: '/api/individual-trips/owner-action', preauth: false, body: { ...action, operationId: crypto.randomUUID(), expectedRevision: state!.revision } });
  }
  const formProps = { disabled, onError: showError };
  async function paymentAction(action: 'purchase' | 'refresh' | 'recover', offer: TripOffer, amountMinor?: number) {
    if (disabled || pendingRef.current) return;
    await transmit({ url: '/api/individual-trips/payment', preauth: false, body: { action, offerId: offer.id,
      quoteId: offer.quoteId, ...(action === 'purchase' ? { expectedAmountMinor: amountMinor } : {}) } });
  }
  function profileFields(item?: TripProfile, onPhoneChange?: (phone: string) => void) {
    return <><div className={styles.grid}><Field label={t('Parent / guardian name', 'שם הורה / אפוטרופוס')}><input name="guardianName" autoComplete="name" required maxLength={160} defaultValue={item?.guardianName} /></Field>
      <Field label={t('Phone', 'טלפון')}><input name="phone" autoComplete="tel" type="tel" maxLength={40} defaultValue={item?.phone} onChange={event => onPhoneChange?.(event.target.value)} /></Field></div>
      <Field label={t('Preferred pickup areas', 'אזורי איסוף מועדפים')} hint={t('Separate areas with commas. A final hub requires your acceptance.', 'הפרידו אזורים בפסיקים. נקודת איסוף סופית מחייבת את הסכמתכם.')}><input name="pickupAreas" maxLength={1000} defaultValue={item?.pickupAreas.join(', ')} /></Field>
      <Check name="contactConsent" required checked={item?.contactConsent}>{t('I allow contact about my Fishing Academy account and requests.', 'אני מסכים/ה ליצירת קשר לגבי חשבון האקדמיה לדיג והבקשות שלי.')}</Check>
      <Check name="marketingConsent" checked={item?.marketingConsent}>{t('Optional: send me program news and promotional updates.', 'רשות: שלחו לי חדשות ועדכונים שיווקיים על התוכנית.')}</Check></>;
  }

  function parentPaymentControls(offer:TripOffer){
    const components=paymentOffers(state!,offer),activeChildren=components.flatMap(component=>component.children.filter(child=>child.status!=='cancelled'));
    if(!components.every(component=>component.acceptedAt)||!activeChildren.length)return null;
    const due=dueMinor(state!,offer),credit=householdCreditMinor(state!,offer.householdId);
    const payable=due>0&&parentOfferPayable(state!,offer,new Date(snapshot!.observedAt));
    const matchingBalance=!offer.invoice||due===(offer.invoice.verifiedRemainingMinor??offer.invoice.amountMinor);
    let paymentUrl: string | null = null;
    if (offer.invoice) { try { const url = new URL(offer.invoice.url); if (url.protocol === 'https:' && ['invoice.stripe.com', 'pay.stripe.com'].includes(url.hostname) && !url.username && !url.password) paymentUrl = url.href; } catch { /* no unverified external payment link */ } }
    return <div className={styles.actions}>
        {payable && matchingBalance && snapshot!.capabilities.cardPurchase && (!offer.invoice || (offer.cardOrder && !offer.cardOrder.sentAt)) &&
          <button type="button" className={styles.primary} disabled={disabled} onClick={() => void paymentAction('purchase',offer,due)}>{t('Email my card payment link', 'שלחו לי קישור לתשלום בכרטיס')} · <bdi>{money(due)}</bdi></button>}
        {payable && matchingBalance && paymentUrl && offer.invoice?.status === 'open' && <a className={styles.primary} href={paymentUrl} target="_blank" rel="noreferrer">{t('Pay for this trip with Stripe', 'תשלום עבור הטיול ב־Stripe')}</a>}
        {payable && !matchingBalance && offer.invoice?.status === 'open' && <p className={styles.hint}>{t('Your account balance has changed. Please wait for an updated invoice before paying through an earlier email link.', 'היתרה בחשבון השתנתה. אנא המתינו לחשבונית מעודכנת לפני תשלום דרך קישור שכבר נשלח בדוא״ל.')}</p>}
        {matchingBalance && offer.cardOrder?.sentAt && <p className={styles.hint}>{t('Payment link sent to your verified email.', 'קישור לתשלום נשלח לכתובת הדוא״ל המאומתת שלכם.')}</p>}
        {offer.cardOrder && offer.invoice?.status === 'open' && <button type="button" className={styles.secondary} disabled={disabled} onClick={() => void paymentAction('refresh',offer)}>{t('Check my payment', 'בדיקת התשלום שלי')}</button>}
        {payable && matchingBalance && !paymentUrl && !snapshot!.capabilities.cardPurchase && <p className={styles.hint}>{t('For payment arrangements, contact Rabbi Shlomo at 305-427-8909.', 'לתיאום התשלום פנו לרב שלמה בטלפון 305-427-8909.')}</p>}
        {credit > 0 && payable && !offer.invoice && !offer.cardOrder && <SaveForm {...formProps} label={t('Apply household credit', 'שימוש בזיכוי המשפחתי')} onSave={form => command({ type: 'offer.apply_credit', offerId: offer.id, amountMinor: dollars(get(form, 'amount')) })}><Field label={t('Credit to use (USD)', 'סכום זיכוי לשימוש (דולר)')} hint={`${t('Available', 'זמין')}: ${money(credit)}`}><input name="amount" type="number" min="0.01" step="0.01" max={Math.min(credit, due) / 100} required /></Field></SaveForm>}
      </div>;
  }

  function offerCard(offer: TripOffer) {
    const family = state!.households.find(item => item.id === offer.householdId);
    const allocations = state!.allocations.filter(item => item.offerId === offer.id && !item.restoredAt &&
      offer.children.some(child => child.childId === item.childId && child.status !== 'cancelled'));
    const creditApplied = allocations.filter(item => item.source === 'credit').reduce((sum,item) => sum + item.amountMinor,0);
    const paymentsApplied = allocations.filter(item => item.source === 'receipt').reduce((sum,item) => sum + item.amountMinor,0);
    const activeChildren = offer.children.filter(child => child.status !== 'cancelled');
    const quoted = activeChildren.reduce((sum, child) => sum + child.amountMinor, 0);
    const due = activeChildren.reduce((sum, child) => sum + Math.max(0, child.amountMinor - state!.allocations.filter(item => item.offerId === offer.id && item.childId === child.childId).reduce((value, item) => value + item.amountMinor, 0)), 0);
    const matchingBalance = !offer.invoice || dueMinor(state!,offer) === (offer.invoice.verifiedRemainingMinor ?? offer.invoice.amountMinor);
    return <article key={offer.id} className={styles.offer}>
      <div className={styles.row}><div><p className={styles.eyebrow}>{tripOfferLabel(offer,locale)} · <bdi>{offer.snapshot.date}</bdi></p><h3>{mode === 'owner' ? family?.profile.guardianName : offer.snapshot.pickupHubLabel}</h3></div><Status value={offer.status} t={t} /></div>
      <dl className={styles.facts}>{offer.snapshot.venue&&<div><dt>{t('Fishing location','אתר הדיג')}</dt><dd>{offer.snapshot.venue}</dd></div>}<div><dt>{t('Pickup hub', 'נקודת איסוף')}</dt><dd>{offer.snapshot.pickupHubLabel}</dd></div><div><dt>{t('Leave → return · New York', 'יציאה ← חזרה · ניו יורק')}</dt><dd>{dateTime(offer.snapshot.departureAt)}<br />{dateTime(offer.snapshot.returnAt)}</dd></div>
        {offer.snapshot.meeting&&<div><dt>{t('Your meeting / collection','המפגש והאיסוף שלכם')}</dt><dd>{offer.snapshot.meeting.label} · {offer.snapshot.meeting.mode==='dropoff'?t('Parent drop-off / pickup','הגעה ואיסוף עצמאיים'):t('Transport meeting','מפגש להסעה')}<br/>{dateTime(offer.snapshot.meeting.meetAt)}<br/>{dateTime(offer.snapshot.meeting.collectAt)}</dd></div>}<div><dt>{t('Fishing', 'דיג')}</dt><dd>{dateTime(offer.snapshot.fishingStartAt)}<br />{dateTime(offer.snapshot.fishingEndAt)}</dd></div><div><dt>{t('Equipment / water', 'ציוד / מים')}</dt><dd>{offer.snapshot.equipment || '—'}<br />{offer.snapshot.water || '—'}</dd></div></dl>
      {offer.snapshot.catalogue?.id===STANDARD_CATALOGUE_ID&&<p>{standardTripDescription(locale)}</p>}
      <p>{t('Media group', 'קבוצת מדיה')}: <strong>{offer.snapshot.mediaGroup === 'yes' ? t('Uses media', 'משתמשים במדיה') : t('No video-capable devices', 'ללא מכשירים המאפשרים וידאו')}</strong></p>
      <ul className={styles.cleanList}>{offer.children.map(child => <li key={child.childId} className={styles.childOffer}><div><strong>{child.childName}</strong> <bdi>{money(child.amountMinor)}</bdi>{mode==='parent'?<ParentStatusLabel status={childCalendarStatus(state!,offer,child,new Date(snapshot!.observedAt))} locale={locale}/>:<Status value={child.status} t={t} />}{child.creditRestoredMinor > 0 && <small>{t('Credit restored', 'זיכוי שהוחזר')}: {money(child.creditRestoredMinor)}</small>}</div>
        {child.status !== 'cancelled' && !child.cancellationReceivedAt && <button className={styles.textButton} disabled={disabled} onClick={() => void command({ type: 'booking.cancel', offerId: offer.id, childIds: [child.childId], reason: mode === 'owner' ? 'owner' : 'parent' })}>{t('Request cancellation', 'בקשת ביטול')}</button>}
        {child.cancellationReceivedAt && <small>{t('Cancellation received', 'בקשת הביטול התקבלה')}: {dateTime(child.cancellationReceivedAt)}</small>}</li>)}</ul>
      <div className={styles.summaryLine}><span>{t('Quoted total · active children', 'סכום ההצעה · ילדים פעילים')}</span><strong><bdi>{money(quoted)}</bdi></strong></div>
      {creditApplied > 0 && <div className={styles.summaryLine}><span>{t('Household credit applied', 'זיכוי משפחתי שמומש')}</span><strong><bdi>{money(creditApplied)}</bdi></strong></div>}
      <div className={styles.summaryLine}><span>{t('Payments applied to active children', 'תשלומים ששויכו לילדים המשתתפים')}</span><strong><bdi>{money(paymentsApplied)}</bdi></strong></div>
      <div className={styles.summaryLine}><span>{t('Balance due', 'יתרה לתשלום')}</span><strong><bdi>{money(due)}</bdi></strong></div>
      <p className={styles.hint}>{t('Timely parent cancellation at least 24 hours before departure restores the paid value allocated to that child as household dollar credit. No voluntary cash refund. Other cancellation cases require review.', 'ביטול הורה לפחות 24 שעות לפני היציאה מחזיר את הסכום ששויך לילד כזיכוי דולרי למשק הבית. אין החזר כספי מרצון. מקרים אחרים מחייבים בדיקה.')}</p>
      <p className={styles.hint}>{t('Payment deadline', 'מועד אחרון לתשלום')}: <strong>{dateTime(offer.paymentDeadline)}</strong> · {t('Delivery', 'מסירה')}: <Status value={offer.deliveryState} t={t} /></p>
      {mode === 'parent' && parentOfferAcceptable(offer,new Date(snapshot!.observedAt)) && <SaveForm {...formProps} label={t('Accept this exact offer', 'קבלת ההצעה הזאת')} onSave={() => command({ type: 'offer.accept', offerId: offer.id, quoteId: offer.quoteId, acceptedDate: offer.snapshot.date, pickupHubId: offer.snapshot.pickupHubId })}>
        <Check name="acceptOffer" required>{t('I accept the children, fares, date, pickup hub, schedule and cancellation terms shown above. Acceptance alone is not payment.', 'אני מקבל/ת את פרטי הילדים, המחירים, התאריך, נקודת האיסוף, הזמנים ותנאי הביטול המוצגים. קבלת ההצעה לבדה אינה תשלום.')}</Check></SaveForm>}
      {mode==='parent'&&!offer.weekBundleId&&parentPaymentControls(offer)}
      {mode === 'owner' && (!offer.weekBundleId||state!.weekBundles?.find(bundle=>bundle.id===offer.weekBundleId)?.paymentOfferId===offer.id) && <details className={styles.details}><summary>{t('Delivery, invoice & payment actions', 'פעולות מסירה, חשבונית ותשלום')}</summary><div className={styles.stack}>
        {offer.ownerNote && <p>{t('Owner note', 'הערת מנהל')}: {offer.ownerNote}</p>}
        {offer.deliveryState !== 'sent' && <SaveForm {...formProps} label={t('Record actual manual delivery', 'תיעוד מסירה ידנית שבוצעה')} onSave={form => ownerAction({ action: 'manual_delivery', offerId: offer.id, sentAt: easternInstant(get(form, 'sentAt')), reference: get(form, 'reference'), ...(get(form, 'shortNoticeDeadline') ? { shortNoticeDeadline: easternInstant(get(form, 'shortNoticeDeadline')) } : {}) })}>
          <p className={styles.hint}>{t('This records an offer you actually sent. It does not send a message. The normal deadline is 48 hours after delivery; a short-notice deadline needs explicit agreement.', 'פעולה זו מתעדת הצעה שכבר מסרתם. היא אינה שולחת הודעה. המועד הרגיל הוא 48 שעות לאחר המסירה; מועד מקוצר מחייב הסכמה מפורשת.')}</p>
          <Field label={t('Actual delivery · New York time', 'מסירה בפועל · שעון ניו יורק')} hint={t('Include seconds when recording delivery immediately after preparation.', 'כללו שניות בתיעוד מסירה מיד לאחר הכנת ההצעה.')}><input type="datetime-local" step="1" name="sentAt" required /></Field><Field label={t('Delivery reference', 'אסמכתת מסירה')}><input name="reference" maxLength={200} required /></Field><Field label={t('Agreed short-notice deadline (optional)', 'מועד מקוצר מוסכם (רשות)')}><input type="datetime-local" step="1" name="shortNoticeDeadline" /></Field></SaveForm>}
        {offer.cardOrder && <p>{offer.cardOrder.sentAt ? t('Stripe sent this family its payment link.', 'Stripe שלח למשפחה את קישור התשלום שלה.') : t('The family requested its card payment link.', 'המשפחה ביקשה קישור לתשלום בכרטיס.')}</p>}
        {offer.invoice?.status === 'open' && !matchingBalance && <p className={styles.hint}>{t('The Stripe invoice and household balance differ. Match the cash receipt in Stripe and reconcile this invoice before asking the family to pay. Previously emailed links can still open in Stripe.', 'יש פער בין החשבונית ב־Stripe ליתרת המשפחה. התאימו את קבלת המזומן ב־Stripe ובצעו התאמה כאן לפני בקשת תשלום. קישורים שכבר נשלחו בדוא״ל עדיין יכולים להיפתח ב־Stripe.')}</p>}
        {offer.cardOrder && !offer.invoice && snapshot!.capabilities.cardPurchase && <div className={styles.stack}>
          <button type="button" className={styles.secondary} disabled={disabled} onClick={() => void paymentAction('recover',offer)}>{t('Check interrupted card order', 'בדיקת הזמנת כרטיס שנקטעה')}</button>
          <p className={styles.hint}>{t('A verified invoice can be recovered immediately. An empty order can be released 24 hours after it started.', 'אפשר לשחזר חשבונית מאומתת מיד. הזמנה ריקה ניתנת לשחרור 24 שעות לאחר פתיחתה.')}</p>
          {offer.cardOrder.providerInvoiceId && /^in_[A-Za-z0-9]+$/.test(offer.cardOrder.providerInvoiceId) && <a href={'https://dashboard.stripe.com/invoices/'+offer.cardOrder.providerInvoiceId} target="_blank" rel="noreferrer">{t('Review this invoice in Stripe', 'בדיקת חשבונית זו ב־Stripe')}</a>}
        </div>}
        {offer.invoice && <SaveForm {...formProps} disabled={disabled || !snapshot!.capabilities.stripeLookup} label={t('Reconcile verified invoice', 'התאמת חשבונית מאומתת')} onSave={form => { const cashReceiptIds = selected(form, 'cashReceiptIds'); return ownerAction({ action: 'reconcile_invoice', offerId: offer.id, ...(cashReceiptIds.length ? { cashReceiptIds } : {}) }); }}>
          <p>{t('Invoice', 'חשבונית')}: <bdi>{offer.invoice.id}</bdi> · <Status value={offer.invoice.status} t={t} /></p><fieldset className={styles.choices}><legend>{t('Match actual cash receipts (optional)', 'התאמת קבלות מזומן בפועל (רשות)')}</legend>{state!.receipts.filter(item => item.offerId === offer.id && item.source === 'cash').map(item => <Check name="cashReceiptIds" value={item.id} key={item.id}>{money(item.amountMinor)} · {item.paymentKey}</Check>)}</fieldset><p className={styles.hint}>{t('Select every existing receipt that makes up the invoice’s verified off-Stripe cash total. Reconciliation creates no new cash receipt.', 'בחרו את כל הקבלות הקיימות שמרכיבות את סך המזומן המאומת מחוץ ל־Stripe בחשבונית. ההתאמה אינה יוצרת קבלת מזומן חדשה.')}</p></SaveForm>}
        <SaveForm {...formProps} label={t('Record cash actually received', 'תיעוד מזומן שהתקבל בפועל')} onSave={form => command({ type: 'cash.record_received', offerId: offer.id, receiptReference: get(form, 'receiptReference'), amountMinor: dollars(get(form, 'cashAmount')) })}>
          <div className={styles.grid}><Field label={t('Received amount (USD)', 'סכום שהתקבל (דולר)')}><input name="cashAmount" type="number" required min="0.01" step="0.01" /></Field><Field label={t('Unique cash receipt reference', 'אסמכתה ייחודית לקבלת מזומן')} hint={t('Use Latin letters, numbers, colon, period, slash, underscore or hyphen.', 'השתמשו באותיות לטיניות, מספרים, נקודתיים, נקודה, לוכסן, קו תחתון או מקף.')}><input name="receiptReference" required maxLength={200} /></Field></div><Check name="cashReceived" required>{t('I have actually received this cash. This is not a promise to pay.', 'קיבלתי את המזומן בפועל. זו אינה הבטחה לתשלום.')}</Check></SaveForm>
        <button className={styles.secondary} disabled={disabled || !offer.paymentDeadline || ['cancelled', 'expired'].includes(offer.status)} onClick={() => void command({ type: 'offer.expire', offerId: offer.id })}>{t('Check / process offer expiry', 'בדיקה / טיפול בפקיעת הצעה')}</button>
        {offer.children.some(child => child.status === 'reconciliation_required' || child.cancellationReason === 'owner') && <SaveForm {...formProps} label={t('Resolve cancellation exception', 'הכרעה בחריג ביטול')} onSave={form => command({ type: 'booking.resolve_exception', offerId: offer.id, childIds: selected(form, 'exceptionChild'), grantCredit: yes(form, 'grantCredit'), note: get(form, 'exceptionNote') })}>
          {offer.children.map(child => <Check name="exceptionChild" value={child.childId} key={child.childId}>{child.childName}</Check>)}<Check name="grantCredit">{t('Restore eligible allocated value as credit', 'החזרת סכום משויך מתאים כזיכוי')}</Check><Field label={t('Decision and reason', 'החלטה ונימוק')}><textarea name="exceptionNote" required maxLength={2000} /></Field></SaveForm>}
      </div></details>}
    </article>;
  }

  function weekPurchaseCard(bundle:TripWeekBundle){
    const anchor=state!.offers.find(offer=>offer.id===bundle.paymentOfferId);
    if(!anchor)return <p className={styles.problem} key={bundle.id}>{t('This week purchase needs a refresh before it can be reviewed.','יש לרענן לפני בדיקת רכישת השבוע.')}</p>;
    const components=paymentOffers(state!,anchor),accepted=components.every(offer=>offer.acceptedAt),sent=components.every(offer=>offer.deliveryState==='sent');
    const original=components.reduce((sum,offer)=>sum+offer.children.reduce((value,child)=>value+child.amountMinor,0),0),due=dueMinor(state!,anchor);
    const canAccept=sent&&!accepted&&components.every(offer=>offer.paymentDeadline&&Date.parse(offer.paymentDeadline)>Date.parse(snapshot!.observedAt)&&!offer.expirationRequestedAt&&!['expired','cancelled','reconciliation_required'].includes(offer.status));
    return <article key={bundle.id} className={styles.offer}><p className={styles.eyebrow}>{t('One complete week · one payment','שבוע מלא אחד · תשלום אחד')}</p><h3>{bundle.title}</h3><p>{components.length} {t('actual trip days','ימי טיול בפועל')}</p>
      {components.map(component=><section className={styles.weekComponent} key={component.id}><h4><bdi>{component.snapshot.date}</bdi> · {tripOfferLabel(component,locale)}</h4>{component.snapshot.venue&&<p>{t('Fishing venue','מקום הדיג')}: {component.snapshot.venue}</p>}<p><strong>{component.snapshot.meeting?.label??component.snapshot.pickupHubLabel}</strong> · {component.snapshot.meeting?.mode==='dropoff'?t('Parent drop-off / pickup','הגעה ואיסוף עצמאיים'):t('Transport meeting','מפגש להסעה')}</p><p>{t('Meet / collect','מפגש / איסוף')}: {dateTime(component.snapshot.meeting?.meetAt??component.snapshot.departureAt)} → {dateTime(component.snapshot.meeting?.collectAt??component.snapshot.returnAt)}</p><p>{t('Overall trip','משך הטיול הכולל')}: {dateTime(component.snapshot.departureAt)} → {dateTime(component.snapshot.returnAt)}</p><p>{t('Fishing','דיג')}: {dateTime(component.snapshot.fishingStartAt)} → {dateTime(component.snapshot.fishingEndAt)}</p><p>{component.snapshot.equipment} · {component.snapshot.water}</p><p>{t('Media group','קבוצת מדיה')}: {component.snapshot.mediaGroup==='yes'?t('Uses media','משתמשים במדיה'):t('No video-capable devices','ללא מכשירים המאפשרים וידאו')}</p><ul className={styles.cleanList}>{component.children.map(child=><li key={child.childId}><strong>{child.childName}</strong> · <bdi>{money(child.amountMinor)}</bdi> <ParentStatusLabel locale={locale} status={childCalendarStatus(state!,component,child,new Date(snapshot!.observedAt))}/></li>)}</ul></section>)}
      <div className={styles.summaryLine}><span>{t('Original quoted week','סכום ההצעה המקורית לשבוע')}</span><strong><bdi>{money(original)}</bdi></strong></div><div className={styles.summaryLine}><span>{t('Whole-week balance due','יתרה לתשלום לכל השבוע')}</span><strong><bdi>{money(due)}</bdi></strong></div>
      <p className={styles.hint}>{bundle.terms.note} {t('Cancellation credit is based on actual paid value allocated to each component day. The package payment does not confirm any departure before the owner confirms it.','זיכוי ביטול מבוסס על הסכום ששולם בפועל ושויך לכל יום. תשלום החבילה אינו מאשר יציאה לפני אישור המנהל.')}</p><p className={styles.hint}>{t('Shared payment deadline','מועד תשלום משותף')}: {dateTime(anchor.paymentDeadline)}</p>
      {canAccept&&<SaveForm {...formProps} label={t('Accept this exact whole-week offer','קבלת ההצעה המדויקת לשבוע המלא')} onSave={()=>command({type:'week.accept',bundleId:bundle.id,quoteId:bundle.quoteId,components:components.map(offer=>({offerId:offer.id,quoteId:offer.quoteId,acceptedDate:offer.snapshot.date,pickupHubId:offer.snapshot.pickupHubId}))})}><Check name="acceptWeek" required>{t('I accept every child, date, meeting, schedule, per-day fare and cancellation term shown for this complete week. Acceptance alone is not payment.','אני מקבל/ת את כל פרטי הילדים, התאריכים, המפגשים, הזמנים, המחירים לכל יום ותנאי הביטול המוצגים לשבוע המלא. קבלת ההצעה לבדה אינה תשלום.')}</Check></SaveForm>}
      {!accepted&&!canAccept&&<p className={styles.hint}>{t('This package is awaiting delivery or review, or its acceptance window has closed. Refresh before continuing.','החבילה ממתינה למסירה או לבדיקה, או שחלון הקבלה שלה נסגר. רעננו לפני המשך.')}</p>}
      {accepted&&parentPaymentControls(anchor)}
      <details className={styles.details}><summary>{t('Per-day booking details & cancellation','פרטי הזמנה וביטול לכל יום')}</summary><div className={styles.stack}>{components.map(offerCard)}</div></details>
    </article>;
  }

  const feedbackPanel=(message || problem || busy) && <div className={problem ? styles.problem : styles.notice} role={problem ? 'alert' : 'status'} aria-live="polite">{busy ? signingOut ? t('Signing out…', 'יוצאים מהחשבון…') : t('Saving…', 'שומר…') : problem || message}{pending && <button className={styles.secondary} disabled={busy} onClick={() => void transmit(pending)}>{t('Retry the same operation', 'ניסיון חוזר של אותה פעולה')}</button>}</div>;
  const householdPanel=state&&household?(<section className={styles.card} id="household"><div className={styles.sectionHead}><span className={styles.step}>01</span><div><h2>{t('Who is joining us?', 'מי מצטרפים אלינו?')}</h2><p>{t('Save household details once and reuse them for future requests.', 'שמרו פרטי משפחה פעם אחת והשתמשו בהם בבקשות הבאות.')}</p></div><strong className={styles.credit}>{money(householdCreditMinor(state, household.id))}<small>{t('Household credit', 'זיכוי משפחתי')}</small></strong></div>
            <details className={styles.details}><summary>{t('Contact & pickup preferences', 'פרטי קשר והעדפות איסוף')}</summary><HouseholdContactForm key={household.revision} {...formProps} household={household} t={t} submit={command} fields={onPhoneChange => profileFields(household.profile, onPhoneChange)} /></details>
            <p className={styles.hint}>{t('Current trip requests are for boys ages ', 'הבקשות לטיולים הנוכחיים מיועדות לבנים בגילי ')}<bdi dir="ltr">9–17</bdi>{t('. Younger and older siblings can stay in your household profile; their saved requests and prior offers remain available.', '. אחים צעירים ומבוגרים יותר יכולים להישאר בפרופיל המשפחתי; הבקשות וההצעות הקודמות שלהם נשארות זמינות.')}</p>
            <div className={styles.children}>{household.children.map(child => <article className={styles.child} key={child.id}><div><h3>{child.name}</h3><p>{t('Age', 'גיל')} {child.age} · {child.mediaUse ? t('Uses media', 'משתמש במדיה') : t('No video devices', 'ללא מכשירי וידאו')} · {child.ownsRod ? t('Has a rod', 'יש חכה') : t('Needs a rod', 'נדרשת חכה')}</p>{!isCurrentTripChildEligible(child) && <p className={styles.hint}>{t('Outside the current request age range: ', 'מחוץ לטווח הגילים לבקשות הנוכחיות: ')}<bdi dir="ltr">9–17</bdi>.</p>}{child.fishingExperience && <p className={styles.hint}>{child.fishingExperience}</p>}</div><button className={styles.secondary} disabled={disabled} onClick={() => setEditingChild(child.id)}>{t('Edit', 'עריכה')}</button></article>)}</div>
            <ChildForm key={editingChild ?? 'new-child'} child={household.children.find(child => child.id === editingChild)} t={t} {...formProps} onSave={async (child, id) => { await command({ type: 'child.save', ...(id ? { childId: id } : {}), child }); }} />
            {editingChild && <button className={styles.textButton} disabled={disabled} onClick={() => setEditingChild(null)}>{t('Add a different child', 'הוספת ילד אחר')}</button>}
          </section>):null;
  const requestPanel=state&&household?(<section className={styles.card} id="requests"><div className={styles.sectionHead}><span className={styles.step}>02</span><div><h2>{t('Which dates could work?', 'אילו תאריכים יכולים להתאים?')}</h2><p>{t('All dates means separate interest in each outing. Any date means alternatives for one child, not multiple children or bookings.', 'כל התאריכים פירושו התעניינות בכל יציאה בנפרד. תאריך אחד מבין האפשרויות פירושו חלופות לאותו ילד, ולא ילדים או הזמנות נוספים.')}</p></div></div>
            {household.children.length ? <AvailabilityForm key={editingRequest ?? 'new-request:'+requestDate} initialDate={requestDate} request={household.availability.find(item => item.id === editingRequest)} t={t} household={household} submit={command} {...formProps} /> : <p className={styles.empty}>{t('Add a child before selecting dates or seasonal interest.', 'הוסיפו ילד לפני בחירת תאריכים או התעניינות עונתית.')}</p>}
            {editingRequest && <button className={styles.textButton} disabled={disabled} onClick={() => setEditingRequest(null)}>{t('Start a new date request', 'יצירת בקשת תאריכים חדשה')}</button>}
            <ul className={styles.cleanList}>{household.availability.map(request => <li className={styles.savedRequest} key={request.id}><div><strong>{household.children.find(child => child.id === request.childId)?.name}</strong> · {request.selection === 'all' ? t('All selected dates', 'כל התאריכים שנבחרו') : t('Any one of these dates', 'אחד מהתאריכים האלה')}<p>{request.options.map(option => `${option.date} · ${kindName(option.kind)}${option.pickupAreas.length ? ' · ' + option.pickupAreas.join(', ') : ''}`).join(' / ')}</p><Status value={request.status} t={t} />{request.note && <p>{request.note}</p>}</div><div className={styles.actions}><button className={styles.textButton} disabled={disabled} onClick={() => setEditingRequest(request.id)}>{t('Edit', 'עריכה')}</button>{request.status === 'interested' && <button className={styles.textButton} disabled={disabled} onClick={() => void command({ type: 'availability.withdraw', requestId: request.id })}>{t('Withdraw', 'משיכת הבקשה')}</button>}</div></li>)}</ul>
            <h3 className={styles.subheading}>{t('Seasonal interest','התעניינות עונתית')}</h3><p className={styles.hint}>{t('Seasonal interest is separate. Exact dates may be undecided, including during Pesach. It creates no place, charge or deadline.', 'התעניינות עונתית נשמרת בנפרד. אפשר עדיין לא לדעת תאריכים, לרבות במהלך פסח. היא אינה יוצרת מקום, חיוב או מועד לתשלום.')}</p>
            {household.children.length > 0 && <SeasonForm key={editingSeason ?? 'new-season'} interest={household.seasonal.find(item => item.id === editingSeason)} household={household} t={t} submit={command} {...formProps} />}
            {editingSeason && <button className={styles.textButton} disabled={disabled} onClick={() => setEditingSeason(null)}>{t('Start another season', 'בחירת עונה נוספת')}</button>}
            <ul className={styles.cleanList}>{household.seasonal.map(interest => <li className={styles.savedRequest} key={interest.id}><div><strong>{t(tripSeasonLabel(interest.season,'en'),tripSeasonLabel(interest.season,'he'))} {interest.year}</strong><p>{interest.childIds.map(id => household.children.find(child => child.id === id)?.name).join(', ')} · {interest.periods.map(period => ({ before: t('Before', 'לפני'), during: t('During', 'במהלך'), after: t('After', 'אחרי'), dates_unsure: t('Dates unsure', 'התאריכים אינם ידועים') })[period]).join(', ')}</p><p>{interest.possibleWeeks.join(', ')} · {interest.pickupAreas.join(', ')}</p><Status value={interest.status} t={t} />{interest.note && <p>{interest.note}</p>}</div><div className={styles.actions}><button className={styles.textButton} disabled={disabled} onClick={() => setEditingSeason(interest.id)}>{t('Edit', 'עריכה')}</button>{interest.status === 'interested' && <button className={styles.textButton} disabled={disabled} onClick={() => void command({ type: 'seasonal.withdraw', season: interest.season, year: interest.year })}>{t('Withdraw', 'משיכה')}</button>}</div></li>)}</ul>
            <RequestHistory household={household} t={t} />
          </section>):null;
  const paymentsPanel=state?(<section className={styles.card} id="offers"><div className={styles.sectionHead}>{mode==='owner'&&<span className={styles.step}>03</span>}<div><h2>{mode==='parent'?t('Offers & purchases','הצעות ורכישות'):t('Offers, payments & household credit', 'הצעות, תשלומים וזיכוי משפחתי')}</h2><p hidden={mode==='parent'}>{t('A request, accepted offer, invoice or cash promise is not a confirmed payment. The saved record below shows the current state.', 'בקשה, קבלת הצעה, חשבונית או הבטחת מזומן אינן תשלום מאושר. הרשומה השמורה שלהלן מציגה את המצב העדכני.')}</p></div></div>
          {state.offers.length ? <div className={styles.stack}>{mode==='parent'?<>{state.offers.filter(offer=>!offer.weekBundleId).map(offerCard)}{state.weekBundles?.map(weekPurchaseCard)}</>:state.offers.map(offerCard)}</div> : <p className={styles.empty}>{t('No concrete offers yet. Your free date and seasonal interests remain saved separately.', 'עדיין אין הצעות קונקרטיות. ההתעניינות החינמית בתאריכים ובעונות נשמרת בנפרד.')}</p>}
          <details className={styles.details}><summary>{t('Payment receipts & credit history', 'קבלות תשלום והיסטוריית זיכוי')}</summary><div className={styles.tableWrap}><table><caption>{t('Actual payment receipts', 'קבלות על תשלומים בפועל')}</caption><thead><tr><th>{t('Received', 'התקבל')}</th><th>{t('Source / reference', 'מקור / אסמכתה')}</th><th>{t('Amount', 'סכום')}</th><th>{t('Review', 'בדיקה')}</th></tr></thead><tbody>{state.receipts.map(item => <tr key={item.id}><td>{dateTime(item.receivedAt)}</td><td>{item.source === 'cash' ? t('Cash', 'מזומן') : 'Stripe'}<br /><bdi className={styles.reference}>{item.paymentKey}</bdi></td><td><bdi>{money(item.amountMinor)}</bdi></td><td><Status value={item.resolution} t={t} />{item.unappliedMinor > 0 && <p>{t('Unallocated', 'טרם שויך')}: {money(item.unappliedMinor)}</p>}</td></tr>)}</tbody></table></div>
            <ul className={styles.cleanList}>{state.creditLedger.map(item => <li className={styles.savedRequest} key={item.id}><span>{item.kind === 'cancellation_credit' ? t('Cancellation credit', 'זיכוי ביטול') : item.kind==='reconciliation_credit'?t('Reviewed payment credit','זיכוי תשלום לאחר בדיקה'):t('Credit used', 'זיכוי שנוצל')} · {dateTime(item.at)}</span><strong><bdi>{money(item.amountMinor)}</bdi></strong></li>)}</ul>
            {mode==='owner'&&state.receipts.filter(receipt=>receipt.unappliedMinor>0).map(receipt=><details className={styles.details} key={receipt.id}><summary>{t('Resolve unallocated payment','טיפול בתשלום שלא שויך')} · {money(receipt.unappliedMinor)}</summary><SaveForm {...formProps} label={t('Convert reviewed amount to household credit','המרת הסכום שנבדק לזיכוי משפחתי')} onSave={form=>command({type:'receipt.resolve_credit',receiptId:receipt.id,amountMinor:dollars(get(form,'amount')),note:get(form,'note')})}><p>{t('Uses this actual receipt only. Close and reconcile any invoice first. This grants no seat and sends no refund.','שימוש בקבלה זו בלבד. יש לסגור ולהתאים חשבונית תחילה. הפעולה אינה מקנה מקום ואינה שולחת החזר כספי.')}</p><Field label={t('Amount (USD)','סכום בדולר')}><input name="amount" type="number" min="0.01" step="0.01" max={receipt.unappliedMinor/100} required/></Field><Field label={t('Review note / reference','הערת בדיקה / אסמכתה')}><textarea name="note" required maxLength={2000}/></Field></SaveForm></details>)}
            {mode==='owner'&&state.offers.filter(offer=>offer.paymentUnknown&&!offer.invoice).map(offer=><details className={styles.details} key={offer.id}><summary>{t('Resolve unknown payment outcome','בירור תוצאת תשלום לא ידועה')}</summary><SaveForm {...formProps} label={t('Record completed owner review','תיעוד בדיקה שהושלמה')} onSave={form=>command({type:'payment.resolve_unknown',offerId:offer.id,note:get(form,'note'),noAdditionalPayment:true})}><p>{t('For offers without a provider invoice only. Confirm that all actual receipts are recorded and no additional payment remains unverified. This does not mark any unpaid amount paid.','רק להצעות ללא חשבונית ספק. יש לאשר שכל התקבולים בפועל תועדו ושלא נותר תשלום נוסף לא מאומת. הפעולה אינה מסמנת סכום שלא שולם כתשלום.')}</p><Field label={t('Evidence / review note','אסמכתה / הערת בדיקה')}><textarea name="note" required maxLength={2000}/></Field><Check name="reviewed" required>{t('I checked all payment channels for this offer.','בדקתי את כל אמצעי התשלום עבור הצעה זו.')}</Check></SaveForm></details>)}
          </details>
        </section>):null;

  return <main className={styles.workspace} data-parent-ready={mode==='parent'&&access==='ready'||undefined} dir={locale === 'he' ? 'rtl' : 'ltr'} lang={locale}>
    <header className={styles.header}><a href={`/${locale}/florida`} className={styles.brand}><Image src="/groups/brand/jlfa-logo-locked-v1.png" alt={t('Jewish Leadership Fishing Academy', 'האקדמיה היהודית למנהיגות ודיג')} width={92} height={92} priority /><span>Fishing Academy<small>{t('Family trips & leadership', 'טיולי משפחות ומנהיגות')}</small></span></a>
      <details className={styles.accountMenu}><summary>{t('Account','חשבון')}</summary><div className={styles.headerLinks}><a href={`/${locale}/florida`}>{t('Academy home', 'דף הבית של האקדמיה')}</a><a href={`/${locale === 'en' ? 'he' : 'en'}/trips${mode === 'owner' ? '/owner' : ''}${mode==='owner'&&chatCaller?'#chatCaller='+chatCaller:''}`} lang={locale === 'en' ? 'he' : 'en'}>{locale === 'en' ? 'עברית' : 'English'}</a>{access === 'ready' || access === 'join' || access === 'wrong_role' ? <button className={styles.textButton} type="button" disabled={busy} onClick={() => void signOut()}>{t('Sign out', 'יציאה מהחשבון')}</button> : mode==='owner' ? <a href={authHref}>{t('Sign in', 'כניסה')}</a> : null}</div></details></header>
    <div className={styles.hero} hidden={mode==='parent'&&access==='ready'} data-registration={mode==='parent' && (access==='anonymous'||access==='loading') || undefined}><p className={styles.eyebrow}>{mode === 'owner' ? t('Private owner workspace', 'סביבת ניהול פרטית') : t('Free interest · private household', 'התעניינות חינמית · משק בית פרטי')}</p>
      <h1>{mode === 'owner' ? t('Plan the outing. Know every place.', 'מתכננים את הטיול. רואים כל מקום.') : access === 'ready' || access === 'join' ? t('Choose Trip Dates', 'בחירת תאריכים') : t('Register for a fishing trip', 'הרשמה לטיול דיג')}</h1>
      <p>{mode === 'owner' ? t('Review real demand, prepare individual departures and keep delivery, payment and confirmation distinct.', 'בדקו ביקוש אמיתי, הכינו יציאות נפרדות ושמרו על ההבחנה בין מסירה, תשלום ואישור.') : access === 'ready' || access === 'join' ? t('Select your preferred dates and pickup areas. No payment now.', 'בחרו תאריכים ואזורי איסוף שמתאימים לכם. אין צורך לשלם כעת.') : t('Fill in your family’s details and any Sundays that work for you. Then check your email to open your account. Your request is free. A place is confirmed separately.', 'מלאו את פרטי המשפחה ואת ימי הראשון שמתאימים לכם. לאחר מכן תקבלו קישור לחשבון בדוא״ל. הבקשה חינמית. אישור מקום יישלח בנפרד.')}</p></div>
    <div className={styles.content}>
      {!(mode==='parent'&&access==='ready')&&feedbackPanel}
      {access === 'loading' && <p role="status" className={styles.empty}>{t('Loading your private workspace…', 'טוען את הסביבה הפרטית…')}</p>}
      {access === 'unavailable' && <section className={styles.card}><h2>{t('The workspace is temporarily unavailable', 'הסביבה אינה זמינה זמנית')}</h2><p>{t('Your entered details have been kept on this page. Refresh to check the server’s latest state.', 'הפרטים שהזנתם נשמרו בדף זה. רעננו כדי לבדוק את המצב העדכני בשרת.')}</p><button className={styles.secondary} disabled={busy} onClick={() => void reload().catch(showError)}>{t('Refresh saved details', 'רענון הפרטים שנשמרו')}</button></section>}
      {access === 'wrong_role' && <section className={styles.card}><h2>{t('This workspace needs the correct account', 'נדרש חשבון מתאים לסביבה הזאת')}</h2><p>{t('Sign in with your Fishing parent account or the authorized owner account.', 'היכנסו עם חשבון ההורה שלכם באקדמיה לדיג או עם חשבון המנהל המורשה.')}</p>{roleLink && <a className={styles.primary} href={roleLink}>{mode==='parent' ? t('Open Fishing owner workspace','פתיחת סביבת הניהול באקדמיה לדיג') : t('Open my Fishing household','פתיחת החשבון המשפחתי שלי')}</a>}<a className={styles.secondary} href={authHref}>{t('Go to sign in', 'מעבר לכניסה')}</a></section>}
      {access === 'anonymous' && mode === 'parent' && <>
        {!submitted&&<div className={styles.intakeLinks}><a href={authHref}>{t('Already registered? Sign in','כבר נרשמתם? כניסה לחשבון')}</a><a href={resendHref}>{t('Resend link','שליחת קישור חדש')}</a></div>}
        {submitted ? <section className={styles.card} id="registration-saved" aria-labelledby="receipt-title">
          <h2 id="receipt-title" tabIndex={-1} ref={receiptHeading}>{t('Check your email','בדקו את הדוא״ל שלכם')}</h2>
          <p>{t('Your form was received. Check your email for a link to continue. If you already have a Fishing Academy password, you can also sign in below to review your form.','הטופס התקבל. בדקו בדוא״ל אם הגיע קישור להמשך. אם כבר יש לכם סיסמה לאקדמיה לדיג, אפשר גם להיכנס מכאן ולבדוק את הטופס.')}</p>
          <p>{t('Check your spam folder too. If the link has expired or the email is missing, request a new link.','בדקו גם בדואר הזבל. אם הקישור פג או שלא קיבלתם הודעה, בקשו קישור חדש.')}</p>
          <div className={styles.actions}><a href={resendHref} className={styles.primary}>{t('Resend link','שליחת קישור חדש')}</a><a href={authHref} className={styles.secondary}>{t('Sign in','כניסה')}</a></div>
        </section> : <TripIntakeForm {...formProps} t={t} locale={locale} onSubmit={async (email,intake) => {
          await transmit({url:'/api/individual-trips/register',preauth:true,body:{operationId:crypto.randomUUID(),displayName:intake.profile.guardianName,email,locale,adultConfirmed:true,intake}});
        }}/>}
      </>}
      {access === 'anonymous' && mode === 'owner' && <section className={styles.card}><h2>{t('Owner sign in','כניסת מנהל')}</h2>
        {chatCaller&&<p className={styles.hint}>{t('Your Site caller reference will return with you after owner sign-in.','מזהה הפנייה מהאתר יישמר לאחר כניסת המנהל.')}</p>}
        <a className={styles.primary} href={authHref}>{t('Sign in to the owner workspace','כניסה לסביבת הניהול')}</a>
      </section>}
      {mode==='parent'&&(access==='ready'||access==='join')&&intakes&&intakes.drafts.length>0&&
        <ReviewIntakes {...formProps} t={t} pending={intakes} household={household} onRefresh={reload}
          onDismiss={operationId=>transmit({url:'/api/individual-trips/intake/dismiss',preauth:false,body:{operationId}})}
          onClaim={input=>transmit({url:'/api/individual-trips/intake',preauth:false,body:input})}/>}
      {access==='join'&&Boolean(intakes?.drafts.length)&&!showBlankJoin&&<button className={styles.textButton} type="button" onClick={()=>setShowBlankJoin(true)}>{t('Prefer to enter your own household details? Open a blank form','מעדיפים להזין פרטי משפחה מחדש? פתחו טופס ריק')}</button>}
      {access === 'join' && (intakes?.drafts.length===0||showBlankJoin) && <section className={styles.card}><div className={styles.sectionHead}><span className={styles.step}>01</span><div><h2>{t('Create your Fishing household', 'יצירת משק הבית באקדמיה לדיג')}</h2><p>{t('You are signed in. Joining creates a new private Fishing household for this account.', 'אתם מחוברים. ההצטרפות יוצרת משק בית פרטי חדש באקדמיה לדיג עבור חשבון זה.')}</p></div></div><SaveForm {...formProps} label={t('Create my free household', 'יצירת משק בית חינמי')} onSave={form => command({ type: 'household.create', profile: profile(form) }, true)}>{profileFields()}<Check name="adultJoin" required>{t('I am an adult parent or guardian and choose to join Fishing Academy with this account.', 'אני הורה או אפוטרופוס מבוגר/ת ובוחר/ת להצטרף לאקדמיה לדיג עם חשבון זה.')}</Check></SaveForm></section>}
      {access === 'ready' && state && <>
        <nav hidden={mode==='parent'} className={styles.tabs} aria-label={t('Workspace sections', 'חלקי הסביבה')}>{(mode === 'parent' ? [['household', t('Household', 'משק בית')], ['requests', t('Dates & seasons', 'תאריכים ועונות')], ['offers', t('Offers & credit', 'הצעות וזיכוי')]] : [['demand', t('Demand', 'ביקוש')], ['departures', t('Departures', 'יציאות')], ['offers', t('Offers & receipts', 'הצעות וקבלות')], ['households', t('Households', 'משקי בית')],['recognition',t('Leadership','מנהיגות')]]).map(([id, label]) => <a href={`#${id}`} key={id}>{label}</a>)}{mode==='owner'&&snapshot.capabilities.siteChat&&<a href="#site-pairing">{t('Site connection', 'חיבור האתר')}</a>}<button className={styles.textButton} disabled={busy} onClick={() => void reload().catch(showError)}>{t('Refresh', 'רענון')}</button></nav>
        {mode === 'parent' && household && <>
          <ParentTripsDashboard locale={locale} state={state} household={household} observedAt={snapshot.observedAt} disabled={disabled}
            householdPanel={householdPanel} requestPanel={requestPanel} paymentsPanel={paymentsPanel} feedback={feedbackPanel} attention={Boolean(problem)||pending!==null||needsRefresh} renderOffer={offerCard} renderWeekPurchase={weekPurchaseCard} onWeekRequest={input=>command({type:'week.request',...input})} onWeekWithdraw={interestId=>command({type:'week.withdraw',interestId})}
            {...(recognition?{recognition}:{})} onRefresh={()=>void reload().catch(showError)}
            onNewRequest={date=>{setRequestDate(date);setEditingRequest(null);}} onEditRequest={setEditingRequest}
            onChooseMeeting={input=>command({type:'availability.choose_meeting',...input})}/>

        </>}
        {mode === 'owner' && <>
          <section className={styles.card} id="demand"><OwnerSundayDemand state={state} contacts={snapshot.contacts} locale={locale} t={t} disabled={disabled} />
            <details className={styles.details}><summary>{seasonalOwnerPanel?t('Future Keys prices','מחירים עתידיים לקיז'):t('Future offer prices', 'מחירים להצעות עתידיות')}</summary><SaveForm {...formProps} label={t('Save future prices', 'שמירת מחירים עתידיים')} onSave={form => command({ type: 'prices.update', local: seasonalOwnerPanel?{...STANDARD_TRIP_PRICES}:{ firstMinor: dollars(get(form, 'localFirst')), siblingMinor: dollars(get(form, 'localSibling')) }, keys: { firstMinor: dollars(get(form, 'keysFirst')), siblingMinor: dollars(get(form, 'keysSibling')) } })}><p className={styles.hint}>{t('Changes apply to new offers. Existing quote prices stay unchanged.', 'השינויים חלים על הצעות חדשות. מחירי הצעות קיימות אינם משתנים.')}</p><div className={styles.grid}>{(['local', 'keys'] as const).filter(kind=>!seasonalOwnerPanel||kind==='keys').flatMap(kind => [<Field label={`${kindName(kind)} · ${t('first child (USD)', 'ילד ראשון (דולר)')}`} key={kind + 'f'}><input name={kind + 'First'} type="number" min="0.01" step="0.01" defaultValue={state.prices[kind].firstMinor / 100} required /></Field>, <Field label={`${kindName(kind)} · ${t('sibling (USD)', 'אח נוסף (דולר)')}`} key={kind + 's'}><input name={kind + 'Sibling'} type="number" min="0.01" step="0.01" defaultValue={state.prices[kind].siblingMinor / 100} required /></Field>])}</div></SaveForm></details>
          </section>
          <section className={styles.card} id="departures"><div className={styles.sectionHead}><span className={styles.step}>02</span><div><h2>{t('Build an actual departure', 'הכנת יציאה בפועל')}</h2><p>{t('A planning target is not sellable capacity. Count all children, the organizer’s son, driver and other adults.', 'יעד תכנון אינו קיבולת למכירה. ספרו את כל הילדים, בן המארגן, הנהג והמבוגרים הנוספים.')}</p></div></div>
            <div className={styles.departures}>{state.departures.map(item => { const capacity = departureCapacity(state, item); const roster = state.offers.filter(offer => offer.departureId === item.id).flatMap(offer => offer.children.filter(child => child.status !== 'cancelled'));
              return <article className={styles.departure} key={item.id}><div className={styles.row}><h3>{item.title}</h3><Status value={item.status} t={t} /></div><p>{dateTime(item.departureAt)} → {dateTime(item.returnAt)}</p><p>{item.pickupHub.label} · {item.mediaGroup === 'yes' ? t('Media yes', 'משתמשים במדיה') : t('Media no', 'ללא מדיה')}</p><div className={styles.capacity}><strong>{capacity.availablePayingChildren}<small>{t('Available paid places', 'מקומות בתשלום זמינים')}</small></strong><span>{capacity.occupiedPayingChildren}/{capacity.maximumPayingChildren} {t('held / capacity', 'מוחזקים / קיבולת')}<br />{capacity.paidChildren}/{item.minimumPaid} {t('paid / minimum', 'שולמו / מינימום')}<br />{capacity.nonpayingChildren} {t('nonpaying children', 'ילדים ללא תשלום')}</span></div>
                {!item.transport.verified && <p className={styles.inlineWarning}>{t('Transport unverified · planning only', 'ההסעה אינה מאומתת · תכנון בלבד')}</p>}{!capacity.minimumFeasible && <p className={styles.inlineWarning}>{t('Paid minimum exceeds verified capacity', 'המינימום בתשלום גבוה מהקיבולת המאומתת')}</p>}
                <div className={styles.actions}><button className={styles.secondary} disabled={disabled} onClick={() => { setEditingDeparture(item.id); document.getElementById('departure-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}>{t('Edit plan', 'עריכת התכנון')}</button><button className={styles.secondary} disabled={disabled || item.status !== 'draft'} onClick={() => void command({ type: 'departure.confirm', departureId: item.id })}>{t('Confirm departure', 'אישור יציאה')}</button></div>
                <details className={styles.details}><summary>{t('Roster & attendance', 'רשימת משתתפים ונוכחות')}</summary><ul className={styles.cleanList}>{[...(item.sonAttending ? [{ childId: 'organizer-son', childName: t('Organizer’s son · no charge', 'בן המארגן · ללא תשלום') }] : []), ...item.otherNonpayingChildren.map(child => ({ childId: child.id, childName: child.name + ' · ' + t('no charge', 'ללא תשלום') })), ...roster].map(child => <li className={styles.childOffer} key={child.childId}><span>{child.childName}</span><button className={styles.secondary} disabled={disabled} onClick={() => void command({ type: 'departure.attendance', departureId: item.id, childId: child.childId, present: !item.attendance.some(row => row.childId === child.childId && row.present) })}>{item.attendance.some(row => row.childId === child.childId && row.present) ? t('Present · undo', 'נוכח · ביטול') : t('Mark present', 'סימון נוכחות')}</button></li>)}</ul></details>
              </article>; })}</div>
            <div id="departure-editor">{seasonalOwnerPanel ? <OwnerCatalogue locale={locale} editingDepartureId={editingDeparture} onSaved={()=>void reload().catch(showError)}/> : <><DepartureForm key={editingDeparture ?? 'new-departure'} item={state.departures.find(item => item.id === editingDeparture)} t={t} submit={command} {...formProps} />{editingDeparture && <button className={styles.textButton} disabled={disabled} onClick={() => setEditingDeparture(null)}>{t('Start a separate departure', 'הכנת יציאה נפרדת')}</button>}</>}</div>
            <TripScenarioCalculator locale={locale}/>
          </section>
          <section className={styles.card}><h2>{t('Prepare a concrete offer', 'הכנת הצעה קונקרטית')}</h2><p className={styles.hint}>{t('A prepared offer holds capacity but starts no payment clock until actual delivery is recorded. Select only children whose media and schedule fit this outing.', 'הצעה מוכנה מחזיקה קיבולת, אך שעון התשלום אינו מתחיל עד לתיעוד המסירה בפועל. בחרו ילדים שהעדפות המדיה והזמנים שלהם מתאימים לטיול.')}</p><OfferForm state={state} t={t} submit={command} {...formProps} /></section>
        </>}
        {mode==='owner'&&<section className={styles.card}><h2>{t('Waiting list · no held place','רשימת המתנה · ללא מקום שמור')}</h2><p>{t('Keep waiting children separate from held, paid and confirmed places. Preparing a concrete offer moves that child out of the waiting count.','הפרידו ילדים בהמתנה ממקומות מוחזקים, ששולמו ואושרו. הכנת הצעה קונקרטית מוציאה את הילד ממניין הממתינים.')}</p><SaveForm {...formProps} label={t('Save waiting-list entry','שמירת רשומת המתנה')} onSave={form=>{const [householdId,childId]=get(form,'child').split('/');return command({type:'waitlist.save',householdId:householdId!,childId:childId!,departureId:get(form,'departureId'),status:'waiting',note:get(form,'note')});}}><div className={styles.grid}><Field label={t('Departure','יציאה')}><select name="departureId" required>{state.departures.map(item=><option value={item.id} key={item.id}>{item.title}</option>)}</select></Field><Field label={t('Household / child','משק בית / ילד')}><select name="child" required>{state.households.flatMap(family=>family.children.map(child=><option value={family.id+'/'+child.id} key={child.id}>{family.profile.guardianName} / {child.name}</option>))}</select></Field></div><Field label={t('Owner note','הערת מנהל')}><textarea name="note" maxLength={2000}/></Field></SaveForm><ul className={styles.cleanList}>{state.waitlist.map(item=><li className={styles.savedRequest} key={item.id}><span>{state.households.find(family=>family.id===item.householdId)?.children.find(child=>child.id===item.childId)?.name} · {state.departures.find(departure=>departure.id===item.departureId)?.title} · {item.status==='waiting'?t('Waiting','ממתין'):item.status==='offered'?t('Offer prepared','הוכנה הצעה'):t('Withdrawn','נמשך')}</span>{item.status==='waiting'&&<button className={styles.textButton} disabled={disabled} onClick={()=>void command({type:'waitlist.save',departureId:item.departureId,householdId:item.householdId,childId:item.childId,status:'withdrawn',note:item.note})}>{t('Remove from waiting list','הסרה מרשימת המתנה')}</button>}</li>)}</ul></section>}
        {mode==='owner'&&paymentsPanel}
        {mode==='owner'&&recognition&&<section className={styles.card} id="recognition"><h2>{t('Leadership & recognition','מנהיגות והכרה')}</h2>{recognition}</section>}

        {mode === 'owner' && <section className={styles.card} id="households"><h2>{t('Households & original requests', 'משקי בית ובקשות מקוריות')}</h2><p className={styles.hint}>{t('Keep original pickup choices and request order. A different hub is a new offer that needs the parent’s acceptance.', 'שמרו על העדפות האיסוף המקוריות וסדר הבקשות. נקודת איסוף אחרת היא הצעה חדשה שמחייבת הסכמת הורה.')}</p>
          {state.households.map(family => <details className={styles.details} key={family.id}><summary>{family.profile.guardianName} · {family.children.length} {t('children', 'ילדים')} · {money(householdCreditMinor(state, family.id))}</summary><p><bdi>{family.profile.phone}</bdi> · {family.profile.pickupAreas.join(', ') || t('No pickup preference yet', 'טרם נבחר אזור איסוף')}</p><ul>{family.children.map(child => <li key={child.id}><strong>{child.name}</strong> · {child.age} · {child.mediaUse ? t('Media yes', 'משתמש במדיה') : t('Media no', 'ללא מדיה')} · {child.ownsRod ? t('Own rod', 'חכה אישית') : t('Needs rod', 'נדרשת חכה')}<p>{child.fishingExperience}</p></li>)}</ul>
            {family.availability.map(request => <div className={styles.savedRequest} key={request.id}><div><strong>{family.children.find(child => child.id === request.childId)?.name}</strong> · {request.selection === 'all' ? t('All selected', 'כל הנבחרים') : t('Any one', 'אחת מהחלופות')} · <Status value={request.status} t={t} /><p>{request.options.map(option => `${option.date} · ${kindName(option.kind)} · ${option.pickupAreas.join(', ')}`).join(' / ')}</p><p>{request.note}</p><small>{dateTime(request.createdAt)}</small></div></div>)}
            {family.seasonal.map(interest => <p key={interest.id}><strong>{t(tripSeasonLabel(interest.season,'en'),tripSeasonLabel(interest.season,'he'))} {interest.year}</strong> · <Status value={interest.status} t={t} /><br />{interest.childIds.map(id => family.children.find(child => child.id === id)?.name).join(', ')}<br />{interest.periods.map(period => ({ before: t('Before', 'לפני'), during: t('During', 'במהלך'), after: t('After', 'אחרי'), dates_unsure: t('Dates unsure', 'התאריכים אינם ידועים') })[period]).join(', ')} · {interest.possibleWeeks.join(', ')}<br />{interest.pickupAreas.join(', ')}<br />{interest.note}</p>)}</details>)}
        </section>}
        {mode === 'owner' && <aside className={styles.connection}><strong>{t('Connections', 'חיבורים')}</strong><p>{snapshot.capabilities.cardPurchase?t('Parent-requested Stripe card payment links are available. ','קישורי תשלום בכרטיס ב־Stripe לבקשת ההורה זמינים. '):t('Parent-requested card payment links are not connected. ','קישורי תשלום בכרטיס לבקשת ההורה אינם מחוברים. ')}{snapshot.capabilities.stripeLookup ? t('Verified invoice lookup available.', 'בדיקת חשבוניות מאומתת זמינה.') : t('Verified invoice lookup is not connected.', 'בדיקת חשבוניות מאומתת אינה מחוברת.')} {snapshot.capabilities.mailAdmission ? t('Operational mail is admitted; receipt evidence still determines delivery.', 'דואר תפעולי מורשה; הוכחת המסירה נקבעת לפי הרשומה.') : t('Operational email sending is not activated.', 'שליחת דואר תפעולי אינה פעילה.')} {snapshot.capabilities.siteChat?t('Private Site pairing is available below; each connection needs your approval.', 'חיבור לאתר הפרטי זמין למטה; כל חיבור מחייב את אישורכם.'):snapshot.capabilities.ownerChat ? t('Owner-chat connection available.', 'חיבור צ׳אט מנהל זמין.') : t('Owner-chat editing is not connected.', 'עריכת רשומות דרך צ׳אט מנהל אינה מחוברת.')}</p></aside>}
        {mode==='owner'&&snapshot.capabilities.siteChat&&<SitePairing key={chatCaller||'site-pairing'} caller={chatCaller} t={t} locale={locale} disabled={disabled} onError={showError}/>}
      </>}
      <footer className={styles.footer}><p>Fishing Academy · {t('All trip times use America/New_York.', 'כל זמני הטיולים הם לפי שעון ניו יורק.')}</p><a href="https://wa.me/13054278909" target="_blank" rel="noreferrer">{t('Contact us on WhatsApp', 'יצירת קשר בוואטסאפ')} · <bdi>305-427-8909</bdi></a></footer>
    </div>
  </main>;
}

type FormProps = { t: Translate; disabled: boolean; onError: (error: unknown) => void };
function SitePairing({caller,t,locale,disabled,onError}:FormProps&{caller:string;locale:Locale}){
  const [connections,setConnections]=useState<{callerId:string;expiresAt:string;active:boolean}[]>([]),[working,setWorking]=useState(false),[status,setStatus]=useState('');
  const focusPrefill=useRef(Boolean(caller));
  const refresh=useCallback(async()=>{
    const response=await fetch('/api/individual-trips/chat-grants',{credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'}),body=await response.json();
    if(!response.ok||body.ok!==true||!Array.isArray(body.data?.connections))throw new Error(body.error?.code??'UNAVAILABLE');
    setConnections(body.data.connections);
  },[]);
  useEffect(()=>{void Promise.resolve().then(refresh).then(()=>{if(!focusPrefill.current)return;focusPrefill.current=false;
    const section=document.getElementById('site-pairing');section?.scrollIntoView({block:'start'});section?.querySelector<HTMLInputElement>('input[name="callerId"]')?.focus({preventScroll:true});
  }).catch(onError);},[refresh,onError]);
  async function change(action:'connect_site'|'revoke_site',callerId:string,minutes=10){
    if(working||disabled)return;if(!isTripSiteCaller(callerId))throw new Error('INVALID_REQUEST');
    setWorking(true);setStatus('');
    try{
      const session=await fetch('/api/identity/session',{credentials:'same-origin',cache:'no-store'}),sessionBody=await session.json();
      if(!session.ok||typeof sessionBody.data?.csrfToken!=='string')throw new Error('UNAUTHENTICATED');
      const response=await fetch('/api/individual-trips/chat-grants',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRF-Token':sessionBody.data.csrfToken},
        body:JSON.stringify({action,callerId,...(action==='connect_site'?{minutes}:{})})}),body=await response.json();
      if(!response.ok||body.ok!==true)throw new Error(body.error?.code??'UNAVAILABLE');
      await refresh();setStatus(action==='connect_site'?t('Approval saved and checked. Return to the private Site and retry your request.', 'האישור נשמר ונבדק. חזרו לאתר הפרטי ונסו שוב את הבקשה.'):t('Connection revoked and checked.', 'החיבור בוטל ונבדק.'));
    }catch(error){setStatus(t('The result could not be confirmed. Refresh the connection list before another attempt.', 'לא ניתן לאשר את התוצאה. רעננו את רשימת החיבורים לפני ניסיון נוסף.'));onError(error);}
    finally{setWorking(false);}
  }
  return <section className={styles.card} id="site-pairing"><h2>{t('Connect your private Site', 'חיבור האתר הפרטי')}</h2><p className={styles.hint}>{t('Approve the caller reference shown by your private Site. This is a temporary connection for planning departures, waitlist and attendance. It cannot change payments, offers or accounts.', 'אשרו את מזהה הפונה שמציג האתר הפרטי. זהו חיבור זמני לתכנון יציאות, רשימת המתנה ונוכחות. הוא אינו מאפשר לשנות תשלומים, הצעות או חשבונות.')}</p>
    <SaveForm disabled={disabled||working} onError={onError} label={t('Approve this Site connection', 'אישור חיבור זה לאתר')} onSave={form=>change('connect_site',get(form,'callerId'),Number(get(form,'minutes')))}>
      <div className={styles.grid}><Field label={t('Site caller reference', 'מזהה הפונה באתר')} hint={t('A nonsecret reference starting with site_. Paste only the reference from your private Site.', 'מזהה שאינו סודי ומתחיל ב־site_. הדביקו רק את המזהה מהאתר הפרטי שלכם.')}><input name="callerId" required minLength={48} maxLength={48} defaultValue={caller} autoComplete="off" spellCheck={false} dir="ltr"/></Field><Field label={t('Duration in minutes (up to 30)', 'משך בדקות (עד 30)')}><input name="minutes" type="number" min="1" max="30" required defaultValue={10}/></Field></div>
      <Check name="approveSite" required>{t('I approve this exact Site caller for the limited planning access described above.', 'אני מאשר/ת לפונה המדויק הזה באתר את הרשאות התכנון המוגבלות שתוארו לעיל.')}</Check>
    </SaveForm>
    <p className={styles.hint}>{t('Every request rechecks this approval, its expiry and the original owner sign-in. Signing out or revoking it ends access. No grant secret is copied to your browser or the Site.', 'כל בקשה בודקת מחדש את האישור, תוקפו וכניסת המנהל המקורית. יציאה מהחשבון או ביטול האישור מפסיקים את הגישה. סוד ההרשאה אינו מועתק לדפדפן או לאתר.')}</p>
    {status&&<p role="status">{status}</p>}<button className={styles.secondary} disabled={working} onClick={()=>void refresh().catch(onError)}>{t('Refresh connection list', 'רענון רשימת חיבורים')}</button>
    <ul className={styles.cleanList}>{connections.map(item=><li className={styles.savedRequest} key={item.callerId}><div><bdi className={styles.reference}>{item.callerId}</bdi><p>{item.active?t('Approved until', 'מאושר עד'):t('Inactive · recorded expiry', 'אינו פעיל · תוקף שנרשם')}: {new Intl.DateTimeFormat(locale==='he'?'he-IL':'en-US',{dateStyle:'medium',timeStyle:'short',timeZone:TRIP_TIME_ZONE}).format(new Date(item.expiresAt))}</p></div><button className={styles.secondary} disabled={disabled||working||!item.active} onClick={()=>void change('revoke_site',item.callerId).catch(onError)}>{t('Revoke connection', 'ביטול החיבור')}</button></li>)}</ul>
  </section>;
}
function HouseholdContactForm({ household, fields, t, disabled, onError, submit }: FormProps & { household: TripHousehold; fields: (onPhoneChange: (phone: string) => void) => ReactNode; submit: Submit }) {
  const [phone, setPhone] = useState(household.profile.phone), [optIn, setOptIn] = useState(() => currentTripWhatsAppConsent(household));
  return <SaveForm disabled={disabled} onError={onError} label={t('Save household details', 'שמירת פרטי משק הבית')} onSave={form => submit({ type: 'household.update', profile: profile(form), tripWhatsAppOptIn: optIn && yes(form, 'contactConsent') })}>
    {fields(value => { setPhone(value); setOptIn(false); })}
    <label className={styles.check}><input name="tripWhatsAppOptIn" type="checkbox" checked={optIn} disabled={!normalizeTripPhone(phone)} onChange={event => setOptIn(event.target.checked)} /><span>{t('WhatsApp me about these trip requests (optional).', 'אפשר לפנות אליי בוואטסאפ לגבי בקשות הטיול האלה (רשות).')}</span></label>
    <p className={styles.hint}>{t('This confirms only the phone number above for private trip coordination. It is separate from marketing updates. Changing the number requires checking this choice again.', 'האישור מתייחס רק למספר הטלפון שמופיע למעלה ולתיאום טיולים פרטי. הוא נפרד מעדכונים שיווקיים. שינוי המספר מחייב לסמן את הבחירה מחדש.')}{!normalizeTripPhone(phone) && <> {t('Enter a complete phone number to choose WhatsApp.', 'הזינו מספר טלפון מלא כדי לבחור בוואטסאפ.')}</>}</p>
  </SaveForm>;
}
function RequestHistory({ household, t }: { household: TripHousehold; t: Translate }) {
  const dates = household.availability.filter(item => item.history.length), seasons = household.seasonal.filter(item => item.history?.length);
  if (!dates.length && !seasons.length) return null;
  const childName = (id: string) => household.children.find(child => child.id === id)?.name ?? id;
  return <details className={styles.details}><summary>{t('Earlier request details', 'פרטי בקשות קודמים')}</summary><ul className={styles.cleanList}>
    {dates.flatMap(request => request.history.map((item, index) => <li key={`${request.id}-${index}`}><strong>{childName(request.childId)}</strong> · {item.selection === 'all' ? t('All selected dates', 'כל התאריכים שנבחרו') : t('Any one of these dates', 'אחד מהתאריכים האלה')}<p>{item.options.map(option => `${option.date} · ${option.kind === 'keys' ? t('Florida Keys', 'פלורידה קיז') : t('Local fishing', 'דיג מקומי')} · ${option.pickupAreas.join(', ')}`).join(' / ')}</p><Status value={item.status} t={t} />{item.note && <p>{item.note}</p>}</li>))}
    {seasons.flatMap(interest => interest.history!.map((item, index) => <li key={`${interest.id}-${index}`}><strong>{t(tripSeasonLabel(interest.season,'en'),tripSeasonLabel(interest.season,'he'))} {interest.year}</strong><p>{item.childIds.map(childName).join(', ')} · {item.periods.map(period => ({ before: t('Before', 'לפני'), during: t('During', 'במהלך'), after: t('After', 'אחרי'), dates_unsure: t('Dates unsure', 'התאריכים אינם ידועים') })[period]).join(', ')}</p><p>{item.possibleWeeks.join(', ')} · {item.pickupAreas.join(', ')}</p><Status value={item.status} t={t} />{item.note && <p>{item.note}</p>}</li>))}
  </ul></details>;
}
function ChildForm({ child, t, disabled, onError, onSave }: FormProps & { child?: TripChild | undefined; onSave: (child: Omit<TripChild, 'id'>, id?: string) => Promise<void> }) {
  return <details className={styles.details} open={Boolean(child)}><summary>{child ? t('Edit child details', 'עריכת פרטי ילד') : t('Add a child', 'הוספת ילד')}</summary>
    <SaveForm disabled={disabled} onError={onError} label={t('Save child', 'שמירת ילד')} onSave={form => onSave(readChild(form),child?.id)}>
      <ChildFields t={t} child={child}/>
    </SaveForm></details>;
}
function AvailabilityForm({ household, request, initialDate='', t, disabled, onError, submit }: FormProps & { household: TripHousehold; request?: TripAvailability | undefined; initialDate?:string; submit: Submit }) {
  const [options, setOptions] = useState(() => (request?.options ?? [{ date: initialDate, kind: 'local' as const, pickupAreas: household.profile.pickupAreas }]).map(option => ({ ...option, id: crypto.randomUUID() })));
  const eligibleChildren = household.children.filter(isCurrentTripChildEligible);
  if (request && !eligibleChildren.some(child => child.id === request.childId)) return <p className={styles.hint}>{t('This saved request is outside the current offer for ages ', 'הבקשה השמורה הזאת מחוץ להצעה הנוכחית לגילי ')}<bdi dir="ltr">9–17</bdi>{t('. You can still read or withdraw it below. Start a new request for an eligible child; prior offers keep their original terms.', '. אפשר עדיין לקרוא או למשוך אותה בהמשך. אפשר לפתוח בקשה חדשה לילד בטווח הגילים המתאים; תנאי ההצעות הקודמות נשמרים.')}</p>;
  if (!eligibleChildren.length) return <p className={styles.empty}>{t('No children are currently listed in the request age range: ', 'לא רשומים כרגע ילדים בטווח הגילים לבקשות: ')}<bdi dir="ltr">9–17</bdi>{t('. You can keep every sibling’s profile and review or withdraw saved requests below.', '. אפשר לשמור את פרופילי כל האחים ולעיין בבקשות השמורות או למשוך אותן בהמשך.')}</p>;
  return <SaveForm disabled={disabled} onError={onError} label={request ? t('Update date request', 'עדכון בקשת תאריכים') : t('Save free date interest', 'שמירת התעניינות חינמית בתאריכים')} onSave={form => submit({ type: 'availability.save', ...(request ? { requestId: request.id } : {}), childId: get(form, 'childId'), selection: get(form, 'selection') as 'all' | 'any', options: options.map(({ id }) => ({ date: get(form, 'date-' + id), kind: get(form, 'kind-' + id) as 'local' | 'keys', pickupAreas: list(get(form, 'area-' + id)) })), note: get(form, 'note') })}>
    <p className={styles.hint}>{t('Trip and seasonal requests are currently for boys ages ', 'בקשות לטיולים ולהתעניינות עונתית מיועדות כרגע לבנים בגילי ')}<bdi dir="ltr">9–17</bdi>{t('. Saving interest is free and does not reserve a place.', '. שמירת התעניינות היא חינמית ואינה שומרת מקום.')}</p>
    <div className={styles.grid}><Field label={t('For which child?', 'עבור איזה ילד?')}><select name="childId" required defaultValue={request?.childId} disabled={Boolean(request)}>{eligibleChildren.map(child => <option value={child.id} key={child.id}>{child.name}</option>)}</select>{request && <input type="hidden" name="childId" value={request.childId} />}</Field><Field label={t('How do these dates fit?', 'איך התאריכים האלה מתאימים?')}><select name="selection" defaultValue={request?.selection ?? 'any'}><option value="any">{t('Any one of these dates', 'אחד מהתאריכים האלה')}</option><option value="all">{t('Every selected date', 'כל תאריך שנבחר')}</option></select></Field></div>
    {options.map((option, index) => <div className={styles.option} key={option.id}><div className={styles.grid}><Field label={`${t('Trip date', 'תאריך טיול')} ${index + 1}`}><input name={'date-' + option.id} type="date" required defaultValue={option.date} /></Field><Field label={t('Outing type', 'סוג טיול')}><select name={'kind-' + option.id} defaultValue={option.kind}><option value="local">{t('Full-Day Fishing Trip', 'טיול דיג ליום שלם')}</option><option value="keys">{t('Florida Keys', 'פלורידה קיז')}</option></select></Field></div><Field label={t('Pickup area(s) for this date', 'אזורי איסוף לתאריך זה')}><input name={'area-' + option.id} defaultValue={option.pickupAreas.join(', ')} /></Field>{options.length > 1 && <button className={styles.textButton} type="button" onClick={() => setOptions(rows => rows.filter(row => row.id !== option.id))}>{t('Remove date', 'הסרת תאריך')}</button>}</div>)}
    <button className={styles.secondary} type="button" disabled={options.length >= 30} onClick={() => setOptions(rows => [...rows, { id: crypto.randomUUID(), date: '', kind: 'local', pickupAreas: household.profile.pickupAreas }])}>{t('Add another date option', 'הוספת תאריך נוסף')}</button><Field label={t('Availability note (optional)', 'הערת זמינות (רשות)')}><textarea name="note" maxLength={2000} defaultValue={request?.note} /></Field>
  </SaveForm>;
}
function SeasonForm({ household, interest, t, disabled, onError, submit }: FormProps & { household: TripHousehold; interest?: TripSeasonalInterest | undefined; submit: Submit }) {
  const eligibleChildren = household.children.filter(isCurrentTripChildEligible);
  if (!eligibleChildren.length) return null;
  return <SaveForm disabled={disabled} onError={onError} label={t('Save / update seasonal interest', 'שמירה / עדכון התעניינות עונתית')} onSave={form => submit({ type: 'seasonal.save', season: get(form, 'season') as TripSeasonalInterest['season'], year: Number(get(form, 'year')), childIds: selected(form, 'seasonChild'), periods: selected(form, 'period') as ('before' | 'during' | 'after' | 'dates_unsure')[], possibleWeeks: list(get(form, 'weeks')), pickupAreas: list(get(form, 'pickupAreas')), note: get(form, 'note') })}>
    {interest?.childIds.some(id => !eligibleChildren.some(child => child.id === id)) && <p className={styles.inlineWarning}>{t('This saved season also includes a child outside the current age range: ', 'ההתעניינות העונתית השמורה כוללת גם ילד מחוץ לטווח הגילים הנוכחי: ')}<bdi dir="ltr">9–17</bdi>{t('. Choose eligible children for an updated request. The previous selection remains in its history; you can withdraw the saved request below.', '. לעדכון הבקשה בחרו ילדים בטווח המתאים. הבחירה הקודמת תישמר בהיסטוריה; אפשר למשוך את הבקשה השמורה בהמשך.')}</p>}
    <div className={styles.grid}><Field label={t('Season', 'עונה')}><select name="season" defaultValue={interest?.season ?? 'summer'}><option value="midwinter">{t('Midwinter','חופשת חורף')}</option><option value="summer">{t('Summer', 'קיץ')}</option><option value="pesach">{t('Pesach, including during Pesach', 'פסח, לרבות במהלך פסח')}</option></select></Field><Field label={t('Year', 'שנה')}><input name="year" type="number" min="2026" max="2100" required defaultValue={interest?.year ?? new Date().getFullYear() + 1} /></Field></div>
    <fieldset className={styles.choices}><legend>{t('Interested children · ages ', 'ילדים שמתעניינים · בגילי ')}<bdi dir="ltr">9–17</bdi></legend>{eligibleChildren.map(child => <Check key={child.id} name="seasonChild" value={child.id} checked={interest?.childIds.includes(child.id)}>{child.name}</Check>)}</fieldset>
    <fieldset className={styles.choices}><legend>{t('Possible periods', 'תקופות אפשריות')}</legend>{([['before', t('Before', 'לפני')], ['during', t('During', 'במהלך')], ['after', t('After', 'אחרי')], ['dates_unsure', t('Dates not sure yet', 'עדיין לא בטוחים בתאריכים')]] as const).map(([value, label]) => <Check key={value} name="period" value={value} checked={interest?.periods.includes(value)}>{label}</Check>)}</fieldset>
    <Field label={t('Possible week starting dates (optional)', 'תאריכי תחילת שבוע אפשריים (רשות)')} hint={t('YYYY-MM-DD, separated by commas. Leave blank if undecided.', 'YYYY-MM-DD, מופרדים בפסיקים. השאירו ריק אם טרם החלטתם.')}><input name="weeks" dir="ltr" defaultValue={interest?.possibleWeeks.join(', ')} /></Field><Field label={t('Preferred pickup areas', 'אזורי איסוף מועדפים')}><input name="pickupAreas" defaultValue={(interest?.pickupAreas ?? household.profile.pickupAreas).join(', ')} /></Field><Field label={t('Seasonal availability note', 'הערת זמינות עונתית')}><textarea name="note" maxLength={2000} defaultValue={interest?.note} /></Field>
  </SaveForm>;
}
function OfferForm({ state, t, disabled, onError, submit }: FormProps & { state: TripState; submit: Submit }) {
  const [familyId, setFamilyId] = useState(state.households[0]?.id ?? ''), family = state.households.find(item => item.id === familyId);
  const [departureId,setDepartureId]=useState(''),departure=state.departures.find(item=>item.id===departureId),meetings=departure?departureMeetings(departure):[];
  return <SaveForm disabled={disabled || !state.departures.length || !state.households.length} onError={onError} label={t('Prepare offer and hold places', 'הכנת הצעה והחזקת מקומות')} onSave={form => { const childIds = selected(form, 'offerChild'); return submit({ type: 'offer.prepare', departureId: get(form, 'departureId'), ...(get(form,'meetingId')?{meetingId:get(form,'meetingId')}:{}), householdId: familyId, childIds, requestBindings: childIds.flatMap(childId => get(form, 'binding-' + childId) ? [{ childId, requestId: get(form, 'binding-' + childId) }] : []), ownerNote: get(form, 'ownerNote') }); }}>
    <div className={styles.grid}><Field label={t('Departure', 'יציאה')}><select name="departureId" value={departureId} onChange={event=>setDepartureId(event.target.value)} required><option value="">{t('Select a verified plan', 'בחירת תכנון מאומת')}</option>{state.departures.filter(item => item.status === 'draft' || item.status === 'confirmed').map(item => <option key={item.id} value={item.id}>{item.title} · {localTime(item.departureAt).replace('T', ' ')}</option>)}</select></Field><Field label={t('Household', 'משק בית')}><select value={familyId} onChange={event => setFamilyId(event.target.value)} required><option value="">{t('Select household', 'בחירת משק בית')}</option>{state.households.map(item => <option value={item.id} key={item.id}>{item.profile.guardianName}</option>)}</select></Field></div>
    {departure&&<Field label={t('Exact meeting for this offer','נקודת המפגש המדויקת להצעה זו')} hint={t('This meeting and its times will be frozen in the family’s offer. A different meeting needs their acceptance.','נקודת המפגש והזמנים יישמרו בהצעה המשפחתית. נקודת מפגש אחרת מחייבת את הסכמת המשפחה.')}><select name="meetingId" key={departure.id} defaultValue={meetings[0]?.id??''} required>{meetings.map(point=><option key={point.id} value={point.id}>{point.label} · {point.mode==='dropoff'?t('Parent drop-off / pickup','הגעה ואיסוף עצמאיים'):t('Transport','הסעה')} · {localTime(point.meetAt).replace('T',' ')} → {localTime(point.collectAt).replace('T',' ')} · NY</option>)}</select></Field>}
    <fieldset className={styles.choices} key={familyId}><legend>{t('Children included in this offer', 'ילדים הכלולים בהצעה')}</legend>{family?.children.map(child => <div key={child.id}><Check name="offerChild" value={child.id}>{child.name} · {child.mediaUse ? t('Media yes', 'משתמש במדיה') : t('Media no', 'ללא מדיה')}</Check>{departure&&<p className={styles.hint}>{t('Saved preferences for this date','העדפות שמורות לתאריך זה')}: {family.availability.filter(request=>request.childId===child.id&&request.status==='interested').flatMap(request=>request.options.filter(option=>option.date===localTime(departure.departureAt).slice(0,10)&&option.kind===departure.kind).map(option=>[...option.pickupAreas,...(option.meetingChoices??[]).filter(choice=>choice.departureId===departure.id).map(choice=>meetings.find(point=>point.id===choice.meetingId)?.label??choice.meetingId)].join(', ')||t('No pickup preference','אין העדפת איסוף'))).join(' / ')||t('No matching saved date','אין תאריך שמור מתאים')}</p>}<Field label={t('Original request group', 'קבוצת בקשה מקורית')}><select name={'binding-' + child.id}><option value="">{t('Match this departure automatically', 'התאמה אוטומטית ליציאה זו')}</option>{family.availability.filter(request => request.childId === child.id && request.status === 'interested').map(request => <option value={request.id} key={request.id}>{request.selection === 'all' ? t('All', 'הכול') : t('Any', 'חלופות')} · {request.options.map(option => option.date).join(', ')}</option>)}</select></Field></div>)}</fieldset><Field label={t('Private owner note', 'הערת מנהל פרטית')}><textarea name="ownerNote" maxLength={2000} /></Field>
  </SaveForm>;
}
function DepartureForm({ item, t, disabled, onError, submit }: FormProps & { item?: TripDeparture | undefined; submit: Submit }) {
  const [kind,setKind]=useState(item?.kind??'local'),[desired,setDesired]=useState(String(item?.desiredChildLimit??10)),[activity,setActivity]=useState(String(item?.activityChildLimit??10));
  return <details className={styles.details} open><summary>{item ? t('Edit departure plan', 'עריכת תכנון יציאה') : t('New departure plan', 'תכנון יציאה חדשה')}</summary><SaveForm disabled={disabled} onError={onError} label={t('Save departure plan', 'שמירת תכנון יציאה')} onSave={form => {
    const oldNonpaying = [...(item?.otherNonpayingChildren ?? [])];
    const otherNonpayingChildren = list(get(form, 'nonpaying')).map(name => { const index = oldNonpaying.findIndex(child => child.name === name); return index < 0 ? { id: crypto.randomUUID(), name } : oldNonpaying.splice(index, 1)[0]!; });
    return submit({ type: 'departure.save', ...(item ? { departureId: item.id } : {}), departure: { kind: get(form, 'kind') as 'local' | 'keys', title: get(form, 'title'), desiredChildLimit: Number(get(form, 'desired')), activityChildLimit: Number(get(form, 'activity')), sonAttending: yes(form, 'son'), otherNonpayingChildren,
      transport: { verified: yes(form, 'transportVerified'), totalSeats: Number(get(form, 'seats')), driverAdults: Number(get(form, 'drivers')), otherAdults: Number(get(form, 'adults')), vehicleId: get(form, 'vehicle') }, ownerResourceId: get(form, 'ownerResource'), minimumPaid: Number(get(form, 'minimum')), operationalReady: yes(form, 'operationalReady'), pickupHub: { id: get(form, 'hubId'), label: get(form, 'hubLabel'), permissionConfirmed: yes(form, 'hubPermission') }, departureAt: easternInstant(get(form, 'departureAt')), returnAt: easternInstant(get(form, 'returnAt')), fishingStartAt: easternInstant(get(form, 'fishingStartAt')), fishingEndAt: easternInstant(get(form, 'fishingEndAt')), mediaGroup: get(form, 'mediaGroup') as 'yes' | 'no', equipment: get(form, 'equipment'), water: get(form, 'water') } });
  }}>
    <div className={styles.grid}><Field label={t('Outing name', 'שם הטיול')}><input name="title" required maxLength={160} defaultValue={item?.title} /></Field><Field label={t('Type', 'סוג')}><select name="kind" value={kind} onChange={event=>{const value=event.target.value as 'local'|'keys';setKind(value);if(!item){setDesired(value==='keys'?'15':'10');setActivity(value==='keys'?'15':'10');}}}><option value="local">{t('Full-Day Fishing Trip', 'טיול דיג ליום שלם')}</option><option value="keys">{t('Florida Keys', 'פלורידה קיז')}</option></select></Field></div>
    <p className={styles.hint}>{t('Enter the full Sunday departure-to-return interval in New York time. Local child cap is 10 total; Keys planning target is at most 15. No transport arrangement is assumed.', 'הזינו את כל טווח היציאה והחזרה ביום ראשון לפי שעון ניו יורק. התקרה המקומית היא 10 ילדים בסך הכול; יעד התכנון לקיז הוא עד 15. אין הנחת הסעה מאושרת.')}</p>
    <div className={styles.grid}>{([['departureAt', t('Departure', 'יציאה')], ['fishingStartAt', t('Fishing starts', 'תחילת דיג')], ['fishingEndAt', t('Fishing ends', 'סיום דיג')], ['returnAt', t('Return', 'חזרה')]] as const).map(([name, label]) => <Field key={name} label={label}><input name={name} type="datetime-local" required defaultValue={item ? localTime(item[name]) : ''} /></Field>)}</div>
    <h4>{t('Children & paid minimum', 'ילדים ומינימום בתשלום')}</h4><div className={styles.grid}><Field label={t('Desired total children', 'סך ילדים רצוי')}><input name="desired" type="number" required min="1" max={kind==='keys'?15:10} value={desired} onChange={event=>setDesired(event.target.value)} /></Field><Field label={t('Activity / venue child limit', 'תקרת ילדים לפעילות / אתר')}><input name="activity" type="number" required min="1" max="60" value={activity} onChange={event=>setActivity(event.target.value)} /></Field><Field label={t('Minimum paying children', 'מינימום ילדים משלמים')}><input name="minimum" type="number" required min="1" max="60" defaultValue={item?.minimumPaid ?? 1} /></Field><Field label={t('Media group', 'קבוצת מדיה')}><select name="mediaGroup" defaultValue={item?.mediaGroup ?? 'no'}><option value="no">{t('Media no', 'ללא מדיה')}</option><option value="yes">{t('Media yes', 'משתמשים במדיה')}</option></select></Field></div>
    <Check name="son" checked={item?.sonAttending ?? true}>{t('Organizer’s son attends · occupies a place, no charge', 'בן המארגן משתתף · תופס מקום, ללא חיוב')}</Check><Field label={t('Other nonpaying children, names separated by commas', 'ילדים נוספים ללא תשלום, שמות מופרדים בפסיקים')}><input name="nonpaying" defaultValue={item?.otherNonpayingChildren.map(child => child.name).join(', ')} /></Field>
    <h4>{t('Transport & shared resources', 'הסעה ומשאבים משותפים')}</h4><div className={styles.grid}><Field label={t('Vehicle resource ID', 'מזהה משאב רכב')}><input name="vehicle" required defaultValue={item?.transport.vehicleId} /></Field><Field label={t('Owner / instructor resource ID', 'מזהה משאב מנהל / מדריך')}><input name="ownerResource" required defaultValue={item?.ownerResourceId} /></Field><Field label={t('Verified total vehicle seats', 'סך מושבי רכב מאומת')}><input name="seats" type="number" required min="0" max="80" defaultValue={item?.transport.totalSeats ?? 0} /></Field><Field label={t('Drivers', 'נהגים')}><input name="drivers" type="number" required min="0" max="8" defaultValue={item?.transport.driverAdults ?? 1} /></Field><Field label={t('Other adults', 'מבוגרים נוספים')}><input name="adults" type="number" required min="0" max="15" defaultValue={item?.transport.otherAdults ?? 0} /></Field></div><Check name="transportVerified" checked={item?.transport.verified}>{t('I verified this actual transport capacity, including adults', 'אימתתי את קיבולת ההסעה בפועל, כולל המבוגרים')}</Check>
    <div className={styles.grid}><Field label={t('Pickup hub ID', 'מזהה נקודת איסוף')}><input name="hubId" required defaultValue={item?.pickupHub.id} /></Field><Field label={t('Exact pickup hub / address', 'נקודת איסוף / כתובת מדויקת')}><input name="hubLabel" required defaultValue={item?.pickupHub.label} /></Field></div><Check name="hubPermission" checked={item?.pickupHub.permissionConfirmed}>{t('Venue and pickup permission confirmed', 'הרשאת האתר ונקודת האיסוף אושרה')}</Check>
    <div className={styles.grid}><Field label={t('Included equipment', 'ציוד כלול')}><textarea name="equipment" maxLength={1000} defaultValue={item?.equipment??t('Loaner rod, tackle and bait','חכה בהשאלה, ציוד ופיתיון')} /></Field><Field label={t('Water arrangements', 'סידורי מים')}><textarea name="water" maxLength={1000} defaultValue={item?.water??t('Water supplied','מסופקים מים')} /></Field></div><Check name="operationalReady" checked={item?.operationalReady}>{t('This departure is operationally ready to offer', 'היציאה מוכנה תפעולית להצעה')}</Check>
  </SaveForm></details>;
}

export default IndividualTripsWorkspace;
