"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Locale } from "../../lib/locale.ts";
import { publicAuthAction, resendFishingLink, sessionInfo, takeAuthTokenFragment } from "./client.ts";
import { loginReturnDestination } from "./login-return.ts";
import styles from "./login-client.module.css";
import { isTripSiteCaller,tripSiteCallerFromHash,tripSiteOwnerLoginHref,tripSiteOwnerReturn } from '../individual-trips/site-chat-contract.ts';

type Mode = "login" | "forgot" | "invite" | "reset" | "resend";
type Role = Awaited<ReturnType<typeof sessionInfo>>["role"];

export function destinationForRole(locale: Locale, role: Role): string | null {
  return loginReturnDestination(locale, role, null);
}

const copy = {
  en: {
    title: "Sign in to Fishing Academy",
    help: "Use the private account that was created or invited for you.",
    signupTitle: "Haven’t signed up yet?",
    signupHelp: "Fill out the form to choose your dates, and we’ll email you a link to access your account.",
    signupAction: "Choose dates and sign up",
    email: "Email",
    password: "Password",
    showPassword: "Show password",
    hidePassword: "Hide password",
    signIn: "Sign in",
    forgot: "Forgot password?",
    forgotTitle: "Reset your password",
    forgotHelp: "Enter the email address for your Life Skills account.",
    request: "Send reset email",
    back: "Back to sign in",
    resetAccepted: "If an eligible account exists, a reset email has been sent. The link expires after 15 minutes.",
    activation: "Activate your account",
    reset: "Choose a new password",
    newPassword: "New password — at least 6 characters",
    confirmation: "Confirm new password",
    save: "Save password",
    completed: "Password saved. You can sign in now.",
    invalid: "The details could not be verified. Check them and try again.",
    unavailable: "Sign-in is temporarily unavailable. Try again shortly.",
    token: "This private link is invalid or has expired. Request a new one.",
    unsupported: "This account type is not enabled for independent sign-in.",
    working: "Working…",
  },
  he: {
    title: "כניסה לאקדמיה לדיג",
    help: "יש להשתמש בחשבון הפרטי שנוצר או הוזמן עבורכם.",
    signupTitle: "עדיין לא נרשמתם?",
    signupHelp: "מלאו את הטופס ובחרו תאריכים שמתאימים לכם. נשלח לכם בדוא״ל קישור לקבלת גישה לחשבון.",
    signupAction: "בחירת תאריכים והרשמה",
    email: "דוא״ל",
    password: "סיסמה",
    showPassword: "הצגת סיסמה",
    hidePassword: "הסתרת סיסמה",
    signIn: "כניסה",
    forgot: "שכחתי סיסמה",
    forgotTitle: "איפוס סיסמה",
    forgotHelp: "הזינו את כתובת הדוא״ל של חשבון כישורי חיים.",
    request: "שליחת הודעת איפוס",
    back: "חזרה לכניסה",
    resetAccepted: "אם קיים חשבון מתאים, נשלחה הודעת איפוס. הקישור תקף ל־15 דקות.",
    activation: "הפעלת החשבון",
    reset: "בחירת סיסמה חדשה",
    newPassword: "סיסמה חדשה — לפחות 6 תווים",
    confirmation: "אימות הסיסמה החדשה",
    save: "שמירת הסיסמה",
    completed: "הסיסמה נשמרה. אפשר להיכנס כעת.",
    invalid: "לא ניתן לאמת את הפרטים. בדקו אותם ונסו שוב.",
    unavailable: "הכניסה אינה זמינה כרגע. נסו שוב בעוד זמן קצר.",
    token: "הקישור הפרטי אינו תקף או שפג תוקפו. יש לבקש קישור חדש.",
    unsupported: "סוג חשבון זה אינו זמין לכניסה עצמאית.",
    working: "מעבד…",
  },
} as const;

// Client-only form actions must be ready before their buttons accept input.
const subscribeToHydration = () => () => undefined;

export function LoginClient({ locale, genericFishingEntry=false }: { locale: Locale; genericFishingEntry?:boolean }) {
  const router = useRouter();
  const query = useSearchParams();
  // Keep only in-memory entry context when the secret fragment is removed.
  const [entry]=useState(()=>({mode:query.get('mode'),next:query.get('next'),chatCaller:query.get('chatCaller')}));
  const requested = entry.mode;
  const requestedReturn = entry.next;
  const callerRef=useRef<string|null>(isTripSiteCaller(entry.chatCaller)?entry.chatCaller:null);
  const [siteCaller,setSiteCaller]=useState<string|null>(isTripSiteCaller(entry.chatCaller)?entry.chatCaller:null);
  const sundayReturn=requestedReturn===`/${locale}/trips/keys/return`;
  const fishingEntry=sundayReturn||requestedReturn===`/${locale}/trips`||requestedReturn===`/${locale}/trips/owner`;
  const initialMode: Mode = requested === "invite" || requested === "reset" ? requested :
    fishingEntry && requested === "resend" ? "resend" : "login";
  const [mode, setMode] = useState<Mode>(initialMode);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [resetAccepted, setResetAccepted] = useState(false);
  const [tokenReady, setTokenReady] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const recovery = useRef<{email:string;operationId:string} | null>(null);
  const token = useRef<string | null>(null);
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const t = copy[locale];
  const resendLabel = locale === 'he' ? 'שליחת קישור חדש' : 'Resend link';
  const fishingParentEntry = requestedReturn === `/${locale}/trips`;

  function openRecovery() {
    token.current = null; setTokenReady(false); setStatus(""); setResetAccepted(false);
    setMode(fishingParentEntry || sundayReturn ? "resend" : "forgot");
    if(fishingParentEntry || sundayReturn) window.history.replaceState(null,'',`/${locale}/login?mode=resend&next=${encodeURIComponent(requestedReturn!)}`);
  }

  useEffect(() => {
    if(requestedReturn===`/${locale}/trips/owner`&&!callerRef.current){
      const inherited=tripSiteCallerFromHash(window.location.hash);
      if(inherited){callerRef.current=inherited;void Promise.resolve().then(()=>setSiteCaller(inherited));}
    }
    if (initialMode === "invite" || initialMode === "reset") {
      if(!token.current)token.current = takeAuthTokenFragment(window.location, window.history);
      if(sundayReturn || requestedReturn===`/${locale}/trips`) {
        const safe=new URLSearchParams({mode:initialMode,next:requestedReturn!});
        window.history.replaceState(null,'',`/${locale}/login?${safe}`);
      }
      setTokenReady(Boolean(token.current));
      if (!token.current) setStatus(t.token);
      return;
    }
    if (initialMode === "resend") return;
    void sessionInfo().then(current => {
      const destination = genericFishingEntry && current.role==='parent' ? `/${locale}/login?mode=continue`
        : tripSiteOwnerReturn(locale,current.role,loginReturnDestination(locale, current.role, requestedReturn),callerRef.current);
      if (destination) router.replace(destination);
    }).catch(() => undefined);
  }, [initialMode, locale, requestedReturn, router, t.token,entry.chatCaller,genericFishingEntry,sundayReturn]);

  async function login(form: FormData) {
    if (busy) return;
    setBusy(true); setStatus("");
    try {
      await publicAuthAction("login", { email: form.get("email"), password: form.get("password") });
      const current = await sessionInfo();
      const destination = genericFishingEntry && current.role==='parent' ? `/${locale}/login?mode=continue`
        : tripSiteOwnerReturn(locale,current.role,loginReturnDestination(locale, current.role, requestedReturn),callerRef.current);
      if (!destination) { setStatus(t.unsupported); return; }
      router.replace(destination); router.refresh();
    } catch (error) {
      setStatus(error instanceof Error && error.message === "UNAVAILABLE" ? t.unavailable : t.invalid);
    } finally { setBusy(false); }
  }

  async function requestReset(form: FormData) {
    if (busy || resetAccepted) return;
    setBusy(true); setStatus("");
    try {
      await publicAuthAction("reset/request", { email: form.get("email") }, locale,fishingEntry?(requestedReturn!.endsWith('/owner')?'fishing-trips-owner':'fishing-trips'):undefined);
      setResetAccepted(true); setStatus(fishingEntry?(locale==='he'?'הבקשה התקבלה. עבור חשבון מתאים תתווסף הודעת איפוס לתור השליחה. בדקו בדוא״ל קישור התקף ל־15 דקות.':'Request received. An eligible account’s reset email is queued for delivery. Check your inbox for a link valid for 15 minutes.'):t.resetAccepted);
    } catch { setStatus(t.unavailable); }
    finally { setBusy(false); }
  }

  async function resend(form: FormData) {
    if (busy) return;
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    if (recovery.current?.email !== email) recovery.current = {email,operationId:crypto.randomUUID()};
    setBusy(true); setStatus("");
    try {
      await resendFishingLink(email,locale,recovery.current.operationId);
      recovery.current = null;
      setStatus(locale === 'he' ? 'הבקשה התקבלה. אם הכתובת מתאימה, חפשו בתיבת הדואר ובדואר הזבל קישור להפעלה או לאיפוס הסיסמה. השתמשו בקישור האחרון שקיבלתם. המתינו דקה לפני בקשה נוספת.' :
        'Request received. If the address is eligible, check your inbox and spam for an activation or password reset email. Use the newest link. Allow a minute before requesting another.');
    } catch (error) {
      setStatus(error instanceof Error && error.message === 'RATE_LIMITED' ?
        (locale === 'he' ? 'נשלחו מספר בקשות. נסו שוב מאוחר יותר.' : 'Several requests were made. Please try again later.') : t.unavailable);
    } finally { setBusy(false); }
  }

  async function complete(form: FormData) {
    const password = String(form.get("password") ?? "");
    if (busy || !token.current || [...password].length < 6 || password !== form.get("confirmation")) {
      setStatus(token.current ? t.invalid : t.token); return;
    }
    setBusy(true); setStatus("");
    try {
      await publicAuthAction(mode === "invite" ? "invites/accept" : "reset/complete", { token: token.current, password });
      token.current = null; setTokenReady(false); setPasswordVisible(false); setMode("login"); setStatus(t.completed);
      window.history.replaceState(null, "", fishingEntry&&requestedReturn===`/${locale}/trips/owner`&&isTripSiteCaller(siteCaller)
        ?tripSiteOwnerLoginHref(locale,siteCaller):`/${locale}/login${fishingEntry?'?next='+encodeURIComponent(requestedReturn!):''}`);
    } catch (error) { setStatus(error instanceof Error && error.message === 'UNAVAILABLE' ? t.unavailable : t.token); }
    finally { setBusy(false); }
  }

  const language = locale === "he" ? "en" : "he";
  return <main className={styles.page}>
    <section className={styles.card} aria-labelledby="login-title">
      <header className={styles.brand}>
        {/* Exact approved local brand asset, shared with the authenticated workspace. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/groups/brand/jlfa-logo-locked-v1.png" width={1254} height={1254} alt={locale === "he" ? "האקדמיה לדיג ולמנהיגות יהודית" : "Jewish Leadership Fishing Academy"} />
        <div><strong>{locale === "he" ? "האקדמיה לדיג" : "Fishing Academy"}</strong><small>{locale === "he" ? "המרחב הפרטי" : "Private app"}</small></div>
      </header>
      {mode === "invite" || mode === "reset" ? <form action={(form) => void complete(form)}>
        <h1 id="login-title">{mode === "invite" ? t.activation : t.reset}</h1>
        <label>{t.newPassword}<input id="new-password" name="password" type={passwordVisible ? "text" : "password"} minLength={6} maxLength={128} required autoComplete="new-password" /></label>
        <label>{t.confirmation}<input id="confirm-password" name="confirmation" type={passwordVisible ? "text" : "password"} minLength={6} maxLength={128} required autoComplete="new-password" /></label>
        <button className={styles.passwordToggle} type="button" aria-controls="new-password confirm-password" aria-pressed={passwordVisible} disabled={!hydrated} onClick={() => setPasswordVisible(value => !value)}>{passwordVisible ? t.hidePassword : t.showPassword}</button>
        <button disabled={busy || !hydrated || !tokenReady} type="submit">{busy ? t.working : t.save}</button>
        {fishingEntry && <button type="button" className={styles.secondary} disabled={busy || !hydrated} onClick={openRecovery}>{resendLabel}</button>}
      </form> : mode === "resend" ? <form onSubmit={event => { event.preventDefault(); void resend(new FormData(event.currentTarget)); }}>
        <h1 id="login-title">{resendLabel}</h1>
        <p>{locale === 'he' ? 'הזינו את כתובת הדוא״ל שמילאתם בטופס הדיג. חשבון שממתין להפעלה יקבל קישור לבחירת סיסמה. חשבון פעיל יקבל קישור לאיפוס הסיסמה.' :
          'Enter the email from your Fishing registration. A pending account gets an activation link. An active account gets a password reset link.'}</p>
        <label>{t.email}<input name="email" type="email" required autoComplete="email" dir="ltr" maxLength={254}/></label>
        <button disabled={busy || !hydrated} type="submit">{busy ? t.working : locale === 'he' ? 'שלחו לי קישור בדוא״ל' : 'Email me a new link'}</button>
        <button className={styles.secondary} type="button" disabled={busy} onClick={() => { setMode("login"); setStatus(""); window.history.replaceState(null,'',`/${locale}/login?next=${encodeURIComponent('/'+locale+'/trips')}`); }}>{t.back}</button>
        <a className={styles.language} href="https://wa.me/13054278909" target="_blank" rel="noreferrer">{locale==='he'?'עדיין אין קישור? פנו לרב שלמה בוואטסאפ':'Still missing the email? WhatsApp Rabbi Shlomo'}</a>
      </form> : mode === "forgot" ? <form action={(form) => void requestReset(form)}>
        <h1 id="login-title">{t.forgotTitle}</h1><p>{(fishingEntry||genericFishingEntry)?(locale==='he'?'הזינו את כתובת הדוא״ל של חשבון האקדמיה לדיג שלכם.':'Enter the email address for your Fishing Academy account.'):t.forgotHelp}</p>
        <label>{t.email}<input name="email" type="email" required autoComplete="username" /></label>
        <button disabled={busy || !hydrated || resetAccepted} type="submit">{busy ? t.working : t.request}</button>
        <button className={styles.secondary} disabled={busy || !hydrated} type="button" onClick={() => { setPasswordVisible(false); setMode("login"); setStatus(""); }}>{t.back}</button>
      </form> : <form action={(form) => void login(form)}>
        <h1 id="login-title">{t.title}</h1><p>{t.help}</p>
        {(fishingParentEntry || genericFishingEntry) && <section className={styles.signup} aria-labelledby="signup-title">
          <h2 id="signup-title">{t.signupTitle}</h2>
          <p>{t.signupHelp}</p>
          <Link className={styles.signupLink} href={`/${locale}/trips`}>{t.signupAction}</Link>
        </section>}
        <label>{t.email}<input name="email" type="email" required autoComplete="username" /></label>
        <label>{t.password}<input id="login-password" name="password" type={passwordVisible ? "text" : "password"} required autoComplete="current-password" /></label>
        <button className={styles.passwordToggle} type="button" aria-controls="login-password" aria-pressed={passwordVisible} disabled={!hydrated} onClick={() => setPasswordVisible(value => !value)}>{passwordVisible ? t.hidePassword : t.showPassword}</button>
        <button disabled={busy || !hydrated} type="submit">{busy ? t.working : t.signIn}</button>
        <button className={styles.secondary} disabled={busy || !hydrated} type="button" onClick={() => { setPasswordVisible(false); setMode("forgot"); setStatus(""); }}>{t.forgot}</button>
        {genericFishingEntry && <Link className={styles.secondary} href={`/${locale}/login?mode=resend&next=${encodeURIComponent('/'+locale+'/trips')}`}>{resendLabel}</Link>}
        {(fishingParentEntry || sundayReturn) && <button className={styles.secondary} type="button" disabled={busy || !hydrated} onClick={openRecovery}>{resendLabel}</button>}
      </form>}
      <p className={styles.status} role="status" aria-live="polite">{status}</p>
      {sundayReturn && (mode==='resend'||(mode==='invite'&&status)) && <Link className={styles.signupLink}
        href={`/${locale}/florida/trips/keys`}>{locale==='he'?'בקשת קישור חדש לבירור על יום ראשון':'Request a new Sunday inquiry link'}</Link>}
      {mode !== "invite" && mode !== "reset" && <Link className={styles.language} href={fishingEntry&&requestedReturn===`/${locale}/trips/owner`&&isTripSiteCaller(siteCaller)
        ?tripSiteOwnerLoginHref(language,siteCaller):`/${language}/login${fishingEntry?'?next='+encodeURIComponent(`/${language}/trips${requestedReturn!.endsWith('/owner')?'/owner':''}`)+(mode==='resend'?'&mode=resend':''):''}`}>{language === "he" ? "עברית" : "English"}</Link>}
    </section>
  </main>;
}
