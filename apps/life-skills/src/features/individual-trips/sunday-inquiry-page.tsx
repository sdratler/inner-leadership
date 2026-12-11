'use client';

import { useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { direction, type Locale } from '../../lib/locale.ts';
import { TripLandingHeader } from './trip-landing-header.tsx';
import { sundayInquiryCopy, sundayPickupLabels } from './sunday-inquiry-copy.ts';
import styles from './sunday-inquiry.module.css';

const subscribe = () => () => {};
type PickupArea = keyof typeof sundayPickupLabels;
type RequestBody = {
  operationId: string;
  product: 'keys_sunday';
  locale: Locale;
  adultEmail: string;
  consent: {reply: true; version: 'interest-reply-v1'};
  pickupArea?: PickupArea;
};
type Feedback = 'saved' | 'invalid' | 'unknown' | 'closed' | 'limited' | 'conflict';

async function submitInterest(body: RequestBody): Promise<Feedback> {
  const abort = new AbortController();
  const timer = window.setTimeout(() => abort.abort(), 15_000);
  const options: RequestInit = {cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: abort.signal};
  try {
    const csrf = await fetch('/api/identity/csrf', options);
    if (!csrf.ok) return csrf.status === 429 ? 'limited' : 'unknown';
    const token = (await csrf.json()).data?.csrfToken;
    if (typeof token !== 'string' || !token) return 'unknown';
    const response = await fetch('/api/individual-trips/interest', {...options, method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': token, 'X-LS-Locale': body.locale},
      body: JSON.stringify(body)});
    if (response.status === 400) return 'invalid';
    if (response.status === 404) return 'closed';
    if (response.status === 409) return 'conflict';
    if (response.status === 429) return 'limited';
    if (response.status !== 202) return 'unknown';
    const receipt = await response.json();
    return receipt?.ok === true && receipt.data?.saved === true && receipt.data.booking === false
      && receipt.data.charge === false && receipt.data.access === 'pending' ? 'saved' : 'unknown';
  } catch {
    return 'unknown';
  } finally {
    window.clearTimeout(timer);
  }
}

export function SundayInquiryPage({locale}: {locale: Locale}) {
  const t = sundayInquiryCopy[locale];
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const pending = useRef<RequestBody | null>(null);
  const sending = useRef(false);
  const message = useRef<HTMLParagraphElement>(null);
  const retry = feedback === 'unknown' || feedback === 'limited';
  const locked = busy || !hydrated || retry;
  const finished = feedback === 'saved' || feedback === 'closed' || feedback === 'conflict';

  function show(result: Feedback) {
    setFeedback(result);
    requestAnimationFrame(() => message.current?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || finished || !hydrated) return;
    const form = event.currentTarget;
    if (!pending.current) {
      const data = new FormData(form);
      if (!form.checkValidity() || data.get('reply') !== 'on') { show('invalid'); return; }
      const pickup = String(data.get('pickupArea') ?? '');
      if (pickup && !Object.hasOwn(sundayPickupLabels, pickup)) { show('invalid'); return; }
      pending.current = {operationId: crypto.randomUUID(), product: 'keys_sunday', locale,
        adultEmail: String(data.get('adultEmail')).trim(), consent: {reply: true, version: 'interest-reply-v1'},
        ...(pickup ? {pickupArea: pickup as PickupArea} : {})};
    }
    sending.current = true;
    setBusy(true);
    const result = await submitInterest(pending.current);
    if (result === 'saved' || result === 'invalid') pending.current = null;
    sending.current = false;
    setBusy(false);
    show(result);
  }

  return <main className={styles.page} lang={locale} dir={direction(locale)}>
    <div className={styles.shell}>
      <TripLandingHeader locale={locale} sunday/>
      <div className={styles.content}>
        <div className={styles.intro}>
          <p className={styles.category}>{t.category}</p>
          <h1>{t.title}</h1>
          <p>{t.intro}</p>
          <p className={styles.availability}>{t.noDates}</p>
        </div>
        <div className={styles.card}>
          {feedback && <p className={feedback === 'saved' ? styles.receipt : styles.error}
            ref={message} role={feedback === 'saved' ? 'status' : 'alert'} tabIndex={-1}>{t[feedback]}</p>}
          {!finished && <form noValidate method="post" onSubmit={submit} aria-busy={busy}>
            <fieldset disabled={locked}>
              <label htmlFor="sunday-email">{t.email}</label>
              <input id="sunday-email" name="adultEmail" type="email" dir="ltr" autoComplete="email" required maxLength={254}/>
              <label htmlFor="sunday-pickup">{t.pickup}</label>
              <select id="sunday-pickup" name="pickupArea" defaultValue="">
                <option value="">{t.noPreference}</option>
                {Object.entries(sundayPickupLabels).map(([id, label]) => <option value={id} key={id}>{label[locale]}</option>)}
              </select>
              <label className={styles.consent}><input type="checkbox" name="reply" required/><span>{t.consent}</span></label>
            </fieldset>
            <button type="submit" disabled={busy || !hydrated}>{busy ? t.saving : retry ? t.retry : t.submit}</button>
          </form>}
          <a className={styles.back} href={`/${locale}/florida/trips`}>{t.tripPage}</a>
        </div>
      </div>
    </div>
  </main>;
}
