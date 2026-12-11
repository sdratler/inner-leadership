'use client';
import { useEffect, useRef, useState } from 'react';
import type { Locale } from '../../lib/locale.ts';
import { sessionInfo, takeAuthTokenFragment } from '../identity/client.ts';
import styles from '../identity/login-client.module.css';
import returnStyles from './interest-return.module.css';
import { sundayPickupLabels, sundayInquiryCopy } from './sunday-inquiry-copy.ts';

const wording = {
  en: {
    title:'Your Sunday fishing inquiry', wait:'Opening your private link…',
    signIn:'Sign in with the email account you used for this inquiry.', signInAction:'Sign in',
    setup:'New to Fishing Academy?', familySetup:'Set up my parent account', familyHint:'Use the same email address as your Sunday inquiry.',
    name:'Parent or guardian name', email:'Email', phone:'Phone (optional)', adult:'I am an adult parent or guardian and choose to create my Fishing account.',
    registered:'If your address is eligible, check your email for the private activation link. If you already have an account, sign in.',
    household:'Create my Fishing household', householdHint:'Create your household before choosing where to attach this inquiry.',
    join:'I choose to create a private Fishing household for this account.', contactConsent:'I allow contact about my Fishing Academy account and requests.',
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
    setup:'חדשים באקדמיה לדיג?', familySetup:'פתיחת חשבון הורה', familyHint:'השתמשו בכתובת הדוא״ל שמסרתם בבקשה לדיג ביום ראשון.',
    name:'שם ההורה או האפוטרופוס', email:'דוא״ל', phone:'טלפון (לא חובה)', adult:'אני הורה או אפוטרופוס בגיר ומבקש לפתוח חשבון באקדמיה לדיג.',
    registered:'אם הכתובת מתאימה, חפשו בדוא״ל קישור הפעלה פרטי. אם כבר יש לכם חשבון, היכנסו אליו.',
    household:'יצירת משק הבית שלי באקדמיה לדיג', householdHint:'צרו משק בית לפני בחירת המשפחה שאליה תשויך הבקשה.',
    join:'ברצוני ליצור משק בית פרטי באקדמיה לדיג עבור החשבון הזה.', contactConsent:'אני מסכים/ה ליצירת קשר לגבי חשבון האקדמיה לדיג והבקשות שלי.',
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
type Step = 'loading'|'login'|'register'|'registered'|'household'|'choose'|'done'|'invalid'|'error'|'changed';
const base = '/api/individual-trips/interest/return';
async function send<T>(path:string, csrf:string, body:unknown):Promise<T> {
  const response = await fetch(path, {method:'POST', credentials:'same-origin', cache:'no-store',
    redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
    body:JSON.stringify(body)});
  const envelope = await response.json();
  if (!response.ok || envelope.ok !== true) throw new Error(String(envelope.error?.code ?? 'UNAVAILABLE'));
  return envelope.data as T;
}
async function preauthToken():Promise<string> {
  const csrf = await fetch('/api/identity/csrf',{cache:'no-store',credentials:'same-origin',redirect:'error',referrerPolicy:'no-referrer'});
  const envelope = await csrf.json();
  if (!csrf.ok || typeof envelope.data?.csrfToken !== 'string') throw new Error('UNAVAILABLE');
  return envelope.data.csrfToken;
}
async function keepFragment(token:string) {
  await send(base,await preauthToken(),{token});
}
type ReturnLink = {token:string|null;invite:string|null;invalid:boolean;exchange:Promise<void>|null};
function readReturnLink():ReturnLink {
  const values=new URLSearchParams(window.location.hash.slice(1));
  if (!values.has('invite')) {
    const token=takeAuthTokenFragment(window.location,window.history);
    return {token,invite:null,invalid:!token,exchange:null};
  }
  window.history.replaceState(null,'',window.location.pathname);
  const token=values.get('token')??'', invite=values.get('invite')??'';
  const valid=[...values].length===2 && /^[A-Za-z0-9_-]{43}$/.test(token) && /^[A-Za-z0-9_-]{43}$/.test(invite);
  return {token:valid?token:null,invite:valid?invite:null,invalid:!valid,exchange:null};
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
  const [setupError,setSetupError] = useState(false);
  const link = useRef<ReturnLink>({token:null,invite:null,invalid:false,exchange:null});
  const pendingExchange = useRef<Promise<void>|null>(null);
  const setupIntent = useRef<{kind:Step;body:string;id:string}|null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnPath=`/${locale}/trips/keys/return`;
  const signInPath=`/${locale}/login?next=${encodeURIComponent(returnPath)}`;
  useEffect(() => {
    let active = true;
    async function open() {
      // Consume a newly opened link synchronously, including same-document navigation.
      // StrictMode's repeat mount reuses the parsed result after the address is clean.
      if (window.location.hash) link.current=readReturnLink();
      const opened=link.current;
      const current=()=>active && opened===link.current;
      try {
        if (opened.invalid) throw new Error('INVALID_REQUEST');
        if (opened.token && !opened.exchange) {
          const token=opened.token;
          // If the user opened another link mid-request, its proof cookie must be written last.
          const previous=pendingExchange.current??Promise.resolve();
          opened.exchange=previous.catch(()=>{}).then(()=>keepFragment(token))
            .then(()=>{opened.token=null;}).catch((error:unknown)=>{opened.exchange=null;throw error;});
          pendingExchange.current=opened.exchange;
        }
        await opened.exchange;
        if (!current()) return;
        if (opened.invite) {
          window.location.replace(`/${locale}/login?mode=invite&next=${encodeURIComponent(returnPath)}#token=${opened.invite}`);
          return;
        }
        const session = await sessionInfo();
        if (!current()) return;
        const result = await send<Details|Saved|{needsHousehold:true}>(base+'/prepare',session.csrfToken,{locale});
        if (!current()) return;
        if ('needsHousehold' in result) {setStep('household');return;}
        setPickup(result.pickupArea);
        if ('claimed' in result) {setStep('done');return;}
        setDetails(result);setSelection('');setStep('choose');
      } catch(error) {
        // An invalid fragment fails before the first network await.
        await Promise.resolve();
        if(current())setStep(errorStep(error));
      }
    }
    function onHashChange() {
      if (!window.location.hash) return;
      setStep('loading');setBusy(false);setSetupError(false);setDetails(null);setSelection('');setPickup(null);
      setupIntent.current=null;
      void open();
    }
    window.addEventListener('hashchange',onHashChange);
    void open();
    return () => {active=false;window.removeEventListener('hashchange',onHashChange);};
  },[locale,attempt,returnPath]);
  useEffect(() => {if(step !== 'loading')heading.current?.focus();},[step]);
  async function confirm() {
    if (busy || !details || selection !== details.householdId) return;
    const opened=link.current;
    setBusy(true);
    try {
      const session = await sessionInfo();
      if(opened!==link.current)return;
      const result = await send<Saved>(base+'/claim',session.csrfToken,{locale,householdId:selection,
        interestRevision:details.interestRevision,householdRevision:details.householdRevision});
      if(opened!==link.current)return;
      if (result.claimed !== true) throw new Error('UNAVAILABLE');
      setPickup(result.pickupArea);
      setStep('done');
    } catch(error) {if(opened===link.current)setStep(errorStep(error));}
    finally {if(opened===link.current)setBusy(false);}
  }
  async function submitSetup(form:HTMLFormElement) {
    if(busy)return;
    const opened=link.current;
    setBusy(true);setSetupError(false);
    try {
      const fields=new FormData(form);
      const name=String(fields.get('name')??'').trim();
      const area=String(fields.get('area')??'');
      const input=step==='register'?{displayName:name,email:String(fields.get('email')??'').trim(),adultConfirmed:fields.has('adult'),locale}:
        {profile:{guardianName:name,phone:String(fields.get('phone')??'').trim(),pickupAreas:area?[area]:[],
          contactConsent:fields.has('contactConsent'),marketingConsent:false},adultConfirmed:fields.has('adult'),locale};
      const encoded=JSON.stringify(input);
      if(!setupIntent.current || setupIntent.current.kind!==step || setupIntent.current.body!==encoded){
        setupIntent.current={kind:step,body:encoded,id:crypto.randomUUID()};
      }
      const csrf=step==='register'?await preauthToken():(await sessionInfo()).csrfToken;
      if(opened!==link.current)return;
      await send(base+(step==='register'?'/register':'/household'),csrf,{...input,operationId:setupIntent.current.id});
      if(opened!==link.current)return;
      if(step==='register')setStep('registered');
      else {setStep('loading');setAttempt(n=>n+1);}
    }catch(error){
      if(opened!==link.current)return;
      const outcome=errorStep(error);
      if(outcome==='login'||outcome==='invalid'||outcome==='changed')setStep(outcome);else setSetupError(true);
    }finally{if(opened===link.current)setBusy(false);}
  }
  return <main className={styles.page} dir={locale==='he'?'rtl':'ltr'} lang={locale}>
    <section className={styles.card}>
      <form onSubmit={event=>{event.preventDefault();if(step==='register'||step==='household')void submitSetup(event.currentTarget);else void confirm();}}>
        <h1 ref={heading} tabIndex={-1}>{t.title}</h1>
        {step==='loading' && <p role="status">{t.wait}</p>}
        {(step==='login'||step==='registered') && <>
          <p>{step==='login'?t.signIn:t.registered}</p><a className={styles.signupLink} href={signInPath}>{t.signInAction}</a>
        </>}
        {step==='invalid' && <><p role="alert">{t.unavailable}</p><a className={styles.signupLink}
          href={`/${locale}/florida/trips/keys`}>{locale==='he'?'בקשת קישור חדש לבירור על יום ראשון':'Request a new Sunday inquiry link'}</a></>}
        {step==='login' && <div className={styles.signup}><h2>{t.setup}</h2>
          <button type="button" className={styles.secondary} onClick={()=>setStep('register')}>{t.familySetup}</button></div>}
        {(step==='register'||step==='household') && <>
          <p>{step==='register'?t.familyHint:t.householdHint}</p>
          <label>{t.name}<input type="text" name="name" autoComplete="name" maxLength={120} required/></label>
          {step==='register'?<label>{t.email}<input type="email" name="email" dir="ltr" autoComplete="email" maxLength={254} required/></label>:<>
            <label>{t.phone}<input type="tel" name="phone" dir="ltr" autoComplete="tel" maxLength={40}/></label>
            <label>{sundayInquiryCopy[locale].pickup}<select name="area" className={returnStyles.choice}>
              <option value="">{sundayInquiryCopy[locale].noPreference}</option>
              {Object.entries(sundayPickupLabels).map(([id,label])=><option key={id} value={id}>{label[locale]}</option>)}</select></label>
            <label className={returnStyles.check}><input name="contactConsent" type="checkbox" required/>{t.contactConsent}</label>
          </>}
          <label className={returnStyles.check}><input name="adult" type="checkbox" required/>{step==='register'?t.adult:t.join}</label>
          {setupError&&<p role="alert">{t.network}</p>}
          <button type="submit" disabled={busy}>{step==='register'?t.familySetup:t.household}</button>
        </>}
        {step==='choose' && details && <>
          <p>{t.select}</p>{pickup && <p>{sundayInquiryCopy[locale].pickup} · <bdi>{sundayPickupLabels[pickup][locale]}</bdi></p>}<label>{t.selectLabel}
            <select required className={returnStyles.choice} value={selection} onChange={e=>setSelection(e.target.value)}>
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
