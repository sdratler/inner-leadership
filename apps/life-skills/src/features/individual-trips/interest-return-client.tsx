'use client';
import { useEffect, useRef, useState } from 'react';
import type { Locale } from '../../lib/locale.ts';
import { sessionInfo, takeAuthTokenFragment } from '../identity/client.ts';
import styles from '../identity/login-client.module.css';
import { sundayPickupLabels, sundayInquiryCopy } from './sunday-inquiry-copy.ts';

const wording = {
  en: {
    title:'Your Sunday fishing inquiry', wait:'Opening your private link…',
    signIn:'Sign in with the email account you used for this inquiry.', signInAction:'Sign in',
    setup:'New to Fishing Academy?', familySetup:'Set up your family account', familyHint:'After setting up your family, open this private link again.',
    select:'Choose the Fishing household for this inquiry.', selectLabel:'Household', empty:'Choose a household',
    confirm:'Attach inquiry to this household', saved:'Your Sunday inquiry is attached to your household.',
    note:'No seat is reserved and there is no charge.', trips:'Open family trips',
    unavailable:'This link is unavailable for your signed-in Fishing household. Open your latest email link using the same email account.',
    retry:'Try again', changed:'The inquiry or household has changed. Review the current details before confirming.',
    network:'We couldn’t check the result. Check your connection and try again.',
  },
  he: {
    title:'הבקשה שלכם לדיג ביום ראשון', wait:'הקישור הפרטי נפתח…',
    signIn:'היכנסו עם כתובת הדוא״ל ששימשה לשליחת הבקשה.', signInAction:'כניסה לחשבון',
    setup:'חדשים באקדמיה לדיג?', familySetup:'הגדרת חשבון משפחתי', familyHint:'לאחר הגדרת החשבון המשפחתי, פתחו שוב את הקישור הפרטי.',
    select:'בחרו את המשפחה שאליה תשויך הבקשה.', selectLabel:'משפחה', empty:'בחירת משפחה',
    confirm:'שיוך הבקשה למשפחה שבחרתם', saved:'הבקשה לדיג ביום ראשון שויכה למשפחה שלכם.',
    note:'לא נשמר מקום ואין חיוב.', trips:'לטיולים המשפחתיים',
    unavailable:'הקישור אינו זמין לחשבון המשפחתי המחובר. פתחו את הקישור העדכני בדוא״ל והיכנסו עם אותה כתובת דוא״ל.',
    retry:'ניסיון נוסף', changed:'פרטי הבקשה או המשפחה השתנו. בדקו את הפרטים המעודכנים לפני האישור.',
    network:'לא הצלחנו לבדוק את התוצאה. בדקו את החיבור ונסו שוב.',
  },
};
type Pickup = keyof typeof sundayPickupLabels | null;
type Details = {householdId:string;householdName:string;householdRevision:number;interestRevision:number;pickupArea:Pickup};
type Saved = {claimed:true;pickupArea:Pickup};
type Step = 'loading'|'login'|'choose'|'done'|'invalid'|'error'|'changed';
const base = '/api/individual-trips/interest/return';
async function send<T>(path:string, csrf:string, body:unknown):Promise<T> {
  const response = await fetch(path, {method:'POST', credentials:'same-origin', cache:'no-store',
    redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
    body:JSON.stringify(body)});
  const envelope = await response.json();
  if (!response.ok || envelope.ok !== true) throw new Error(String(envelope.error?.code ?? 'UNAVAILABLE'));
  return envelope.data as T;
}
async function keepFragment(token:string) {
  const csrf = await fetch('/api/identity/csrf',{cache:'no-store',credentials:'same-origin',redirect:'error',referrerPolicy:'no-referrer'});
  const envelope = await csrf.json();
  if (!csrf.ok || typeof envelope.data?.csrfToken !== 'string') throw new Error('UNAVAILABLE');
  await send(base,envelope.data.csrfToken,{token});
}
function errorStep(error:unknown):Step {
  const code = error instanceof Error ? error.message : '';
  if (code === 'UNAUTHENTICATED') return 'login';
  if (code === 'CONFLICT') return 'changed';
  if (code === 'FORBIDDEN' || code === 'NOT_FOUND' || code === 'INVALID_REQUEST') return 'invalid';
  return 'error';
}
export function SundayInterestReturn({locale}:{locale:Locale}) {
  const t = wording[locale];
  const [step,setStep] = useState<Step>('loading');
  const [details,setDetails] = useState<Details|null>(null);
  const [selection,setSelection] = useState('');
  const [pickup,setPickup] = useState<Pickup>(null);
  const [attempt,setAttempt] = useState(0);
  const [busy,setBusy] = useState(false);
  const exchange = useRef<Promise<void>|null>(null);
  const fragment = useRef<string|null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    if (window.location.hash) {
      fragment.current = takeAuthTokenFragment(window.location,window.history);
      if (!fragment.current) {setStep('invalid');return;}
    }
    if (fragment.current && !exchange.current) {
      exchange.current = keepFragment(fragment.current).then(() => {fragment.current=null;})
        .catch((error:unknown) => {exchange.current=null;throw error;});
    }
    async function open() {
      await exchange.current;
      const session = await sessionInfo();
      const result = await send<Details|Saved>(base+'/prepare',session.csrfToken,{locale});
      if (!active) return;
      setPickup(result.pickupArea);
      if ('claimed' in result) {setStep('done');return;}
      setDetails(result);setSelection('');setStep('choose');
    }
    void open().catch((error:unknown) => {if(active)setStep(errorStep(error));});
    return () => {active=false;};
  },[locale,attempt]);
  useEffect(() => {if(step !== 'loading')heading.current?.focus();},[step]);
  async function confirm() {
    if (busy || !details || selection !== details.householdId) return;
    setBusy(true);
    try {
      const session = await sessionInfo();
      const result = await send<Saved>(base+'/claim',session.csrfToken,{locale,householdId:selection,
        interestRevision:details.interestRevision,householdRevision:details.householdRevision});
      if (result.claimed !== true) throw new Error('UNAVAILABLE');
      setPickup(result.pickupArea);
      setStep('done');
    } catch(error) {setStep(errorStep(error));}
    finally {setBusy(false);}
  }
  return <main className={styles.page} dir={locale==='he'?'rtl':'ltr'} lang={locale}>
    <section className={styles.card}>
      <form onSubmit={event=>{event.preventDefault();void confirm();}}>
        <h1 ref={heading} tabIndex={-1}>{t.title}</h1>
        {step==='loading' && <p role="status">{t.wait}</p>}
        {step==='login' && <>
          <p>{t.signIn}</p><a className={styles.signupLink} href={`/${locale}/login?next=${encodeURIComponent('/'+locale+'/trips/keys/return')}`}>{t.signInAction}</a>
        </>}
        {(step==='login'||step==='invalid') && <>
          {step==='invalid' && <p role="alert">{t.unavailable}</p>}
          <div className={styles.signup}><h2>{t.setup}</h2><p>{t.familyHint}</p>
            <a className={styles.signupLink} href={`/${locale}/trips`}>{t.familySetup}</a></div>
        </>}
        {step==='choose' && details && <>
          <p>{t.select}</p>{pickup && <p>{sundayInquiryCopy[locale].pickup} · <bdi>{sundayPickupLabels[pickup][locale]}</bdi></p>}<label>{t.selectLabel}
            <select required style={{minHeight:48,font:'inherit',maxWidth:'100%'}} value={selection} onChange={e=>setSelection(e.target.value)}>
              <option value="">{t.empty}</option><option value={details.householdId}>{details.householdName}</option>
            </select></label>
          <p>{t.note}</p><button type="submit" disabled={busy||selection!==details.householdId}>{t.confirm}</button>
        </>}
        {step==='done' && <><p role="status">{t.saved}</p>{pickup && <p>{sundayInquiryCopy[locale].pickup} · <bdi>{sundayPickupLabels[pickup][locale]}</bdi></p>}
          <p>{t.note}</p><a className={styles.signupLink} href={`/${locale}/trips`}>{t.trips}</a></>}
        {(step==='error'||step==='changed') && <><p role="alert">{step==='changed'?t.changed:t.network}</p>
          <button type="button" onClick={()=>{setStep('loading');setAttempt(n=>n+1);}}>{t.retry}</button></>}
      </form>
    </section>
  </main>;
}
