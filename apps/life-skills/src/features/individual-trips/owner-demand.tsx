'use client';

import { useEffect, useState } from 'react';
import { Field, type Translate } from './family-fields.tsx';
import type { TripKind, TripOwnerContact, TripState } from './contract.ts';
import { drivingDraft, drivingDraftLink, matchingSundayDepartures, ownerDemandRows, ownerSundayDates } from './owner-demand.ts';
import styles from './workspace.module.css';

export function OwnerSundayDemand({ state, contacts, locale, t, disabled }: { state: TripState; contacts?: TripOwnerContact[] | undefined; locale: 'en' | 'he'; t: Translate; disabled: boolean }) {
  const dates = ownerSundayDates(state), [chosenDate, setDate] = useState(dates[0] ?? ''), [kind, setKind] = useState<TripKind>('local');
  const date = dates.includes(chosenDate) ? chosenDate : dates[0] ?? '';
  const [departureChoice, setDeparture] = useState<string | null>(null), [householdId, setHousehold] = useState(''), [meetupOverride, setMeetup] = useState<string | null>(null);
  const [message, setMessage] = useState(''), [checking, setChecking] = useState(false);
  const [verified, setVerified] = useState<{ key: string; text: string | null; href: string | null } | null>(null);
  const rows = ownerDemandRows(state, date, kind), departures = matchingSundayDepartures(state, date, kind);
  const selected = departureChoice === null && departures.length === 1 ? departures[0] : departures.find(row => row.item.id === departureChoice);
  const meetup = meetupOverride ?? selected?.item.pickupHub.label ?? '', key = [state.revision, date, kind, householdId, meetup].join('|');
  const draft = drivingDraft(state, { date, kind, householdId, meetup, locale }), checked = verified?.key === key ? verified : null;
  const preview = checked ? checked.text : draft, href = checked?.href ?? null;
  const parents = [...new Set(rows.filter(row => row.activeInterest || row.offers.length).map(row => row.householdId))];
  const free = rows.filter(row => row.activeInterest && !row.offers.length).length;
  useEffect(() => { if (!verified) return; const timer = setTimeout(() => { setVerified(null); setMessage(t('Check the current permission again before opening a draft.', 'בדקו שוב את ההרשאה הנוכחית לפני פתיחת טיוטה.')); }, 60_000); return () => clearTimeout(timer); }, [verified, t]);
  function change() { setVerified(null); setMessage(''); }
  async function prepare() {
    if (!draft || checking || disabled) return;
    setChecking(true); change();
    try {
      const response = await fetch('/api/individual-trips', { credentials: 'same-origin', cache: 'no-store' }), body = await response.json();
      if (!response.ok || body.ok !== true || body.data?.role !== 'owner' || !body.data.state) throw Error('UNAVAILABLE');
      const latest = body.data.state as TripState, text = drivingDraft(latest, { date, kind, householdId, meetup, locale });
      const link = drivingDraftLink(latest, body.data.contacts as TripOwnerContact[] | undefined, householdId, text);
      setVerified({ key, text, href: link });
      setMessage(link ? t('Permission checked against the current parent account. Review the draft before opening WhatsApp. Nothing has been sent.', 'ההרשאה נבדקה מול חשבון ההורה הנוכחי. בדקו את הטיוטה לפני פתיחת וואטסאפ. דבר לא נשלח.') : text ? t('Copy preview only. A current active parent, service-contact consent and their number-specific WhatsApp confirmation are required for an addressed draft.', 'תצוגה להעתקה בלבד. לטיוטה ממוענת נדרשים חשבון הורה פעיל, הסכמה ליצירת קשר ואישור וואטסאפ של ההורה למספר הנוכחי.') : t('The saved request changed. Refresh the Sunday view before preparing another draft.', 'הבקשה השמורה השתנתה. רעננו את תצוגת יום ראשון לפני הכנת טיוטה נוספת.'));
    } catch { setMessage(t('Current permission could not be checked. The private preview remains available; no message was sent.', 'לא ניתן לבדוק את ההרשאה הנוכחית. התצוגה הפרטית עדיין זמינה; לא נשלחה הודעה.')); }
    finally { setChecking(false); }
  }
  async function copy() {
    if (!preview) return;
    try { await navigator.clipboard.writeText(preview); setMessage(t('Draft copied. Nothing has been sent.', 'הטיוטה הועתקה. דבר לא נשלח.')); }
    catch { setMessage(t('Select and copy the preview text below.', 'בחרו והעתיקו את טקסט התצוגה שלהלן.')); }
  }
  const kindName = (value: TripKind) => value === 'keys' ? t('Florida Keys', 'פלורידה קיז') : t('Local fishing', 'דיג מקומי');
  return <div className={styles.ownerDemand}>
    <div className={styles.sectionHead}><span className={styles.step}>01</span><div><h2>{t('Who requested this Sunday?', 'מי ביקש את יום ראשון הזה?')}</h2><p>{t('Choose a saved date to see the children, their parents and pickup requests. Interest is free and holds no place.', 'בחרו תאריך שמור כדי לראות את הילדים, ההורים ובקשות האיסוף. התעניינות היא חינמית ואינה שומרת מקום.')}</p></div></div>
    {!dates.length ? <p className={styles.empty}>{t('No Sunday requests or departures are saved yet. Seasonal interests remain under each household.', 'עדיין לא נשמרו בקשות לימי ראשון או יציאות. ההתעניינות העונתית נשארת בכל משק בית.')}</p> : <>
      <div className={styles.grid}><Field label={t('Sunday', 'יום ראשון')}><select aria-label={t('Sunday', 'יום ראשון')} value={date} onChange={event => { setDate(event.target.value); setDeparture(null); setHousehold(''); setMeetup(null); change(); }}>{dates.map(value => <option key={value} value={value}>{value}</option>)}</select></Field><Field label={t('Trip', 'טיול')}><select aria-label={t('Trip', 'טיול')} value={kind} onChange={event => { setKind(event.target.value as TripKind); setDeparture(null); setHousehold(''); setMeetup(null); change(); }}><option value="local">{kindName('local')}</option><option value="keys">{kindName('keys')}</option></select></Field></div>
      <p className={styles.hint}>{t('Interest only', 'התעניינות בלבד')}: <strong>{free}</strong> · {t('Children with saved requests for this date', 'ילדים עם בקשות שמורות לתאריך הזה')}: <strong>{rows.length}</strong>. {t('Any-date alternatives count as one child. Held and paid places come from a concrete departure below.', 'חלופות תאריך נספרות כילד אחד. מקומות מוחזקים וששולמו מוצגים רק ליציאה קונקרטית בהמשך.')}</p>
      <ul className={styles.demandPeople} aria-label={t('Children and parents who requested this date', 'ילדים והורים שביקשו את התאריך הזה')}>{rows.map(row => <li key={row.householdId + row.childId}><div><strong>{row.childName}</strong><p>{t('Age', 'גיל')} {row.age} · {t('Parent', 'הורה')}: {row.guardianName}</p><p>{t('Requested pickup', 'איסוף מבוקש')}: {row.pickupAreas.join(', ') || t('Not specified', 'לא צוין')}</p></div><div className={styles.demandTags}>{row.selections.map(selection => <span className={styles.badge} key={selection}>{selection === 'all' ? t('All selected dates', 'כל התאריכים שנבחרו') : t('Any one date', 'אחד מהתאריכים')}</span>)}<span className={styles.badge}>{row.offers.some(offer => offer.paid) && t('Paid place', 'מקום ששולם')}{row.offers.some(offer => offer.paid) && row.offers.some(offer => !offer.paid) && ' · '}{row.offers.some(offer => !offer.paid) && t('Held · payment not confirmed', 'מוחזק · תשלום לא אושר')}{!row.offers.length && (row.activeInterest ? t('Free interest', 'התעניינות חינמית') : t('Alternative already accepted', 'כבר התקבלה חלופה'))}</span></div></li>)}</ul>
      {!rows.length && <p className={styles.empty}>{t('No children requested this date and trip type.', 'אין ילדים שביקשו את התאריך וסוג הטיול האלה.')}</p>}
      <div className={styles.demandCapacity}><h3>{t('Places on an actual departure', 'מקומות ביציאה קיימת')}</h3>
        {!departures.length ? <p>{t('No matching departure is saved. Its seats, vehicle and meeting point are not yet known.', 'לא נשמרה יציאה מתאימה. מספר המקומות, הרכב ונקודת המפגש עדיין אינם ידועים.')}</p> : <>
          <Field label={t('Saved departure', 'יציאה שמורה')}><select aria-label={t('Saved departure', 'יציאה שמורה')} value={selected?.item.id ?? ''} onChange={event => { setDeparture(event.target.value); setMeetup(null); change(); }}><option value="">{t('Select one departure', 'בחירת יציאה אחת')}</option>{departures.map(({ item }) => <option value={item.id} key={item.id}>{item.title} · {item.pickupHub.label}</option>)}</select></Field>
          {selected ? <><p><strong>{selected.item.pickupHub.label}</strong> · {selected.item.status === 'confirmed' ? t('Confirmed departure', 'יציאה מאושרת') : selected.item.status === 'draft' ? t('Planning', 'בתכנון') : selected.item.status === 'completed' ? t('Completed', 'הושלמה') : t('Cancelled', 'בוטלה')}</p><dl className={styles.demandCounts}>
            {[[t('Held · payment unconfirmed', 'מוחזקים · התשלום טרם אושר'), selected.capacity.heldPayingChildren], [t('Actually paid places', 'מקומות ששולמו בפועל'), selected.capacity.paidChildren], [t('Nonpaying children', 'ילדים ללא תשלום'), selected.capacity.nonpayingChildren], [t('Children on the planned roster', 'ילדים ברשימה המתוכננת'), selected.capacity.occupiedPayingChildren + selected.capacity.nonpayingChildren], [t('Vehicle seats · all occupants', 'מושבי רכב · לכל הנוסעים'), selected.item.transport.totalSeats], [t('Driver + other adults', 'נהג ומבוגרים נוספים'), selected.item.transport.driverAdults + selected.item.transport.otherAdults]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl><p>{selected.item.transport.verified && ['draft', 'confirmed'].includes(selected.item.status) ? <>{t('Available paying child places', 'מקומות פנויים לילדים משלמים')}: <bdi dir="ltr"><strong>{selected.capacity.availablePayingChildren}</strong> / {selected.capacity.maximumPayingChildren}</bdi></> : t('No availability claim: transport is unverified or this departure is closed.', 'אין הצהרת זמינות: ההסעה אינה מאומתת או שהיציאה הזאת נסגרה.')}</p><p className={styles.hint}>{t('Vehicle seats include adults. The child roster includes nonpaying children and held places; it is not attendance. Counts cover the whole departure, not just the requests above.', 'מושבי הרכב כוללים מבוגרים. רשימת הילדים כוללת ילדים ללא תשלום ומקומות מוחזקים; זאת אינה רשימת נוכחות. המספרים מתייחסים לכל היציאה, ולא רק לבקשות שמוצגות למעלה.')}</p></> : <p className={styles.hint}>{t('Choose one real departure. Separate outings have separate seats.', 'בחרו יציאה קיימת אחת. לכל טיול נפרד יש מקומות נפרדים.')}</p>}
        </>}
      </div>
      <section className={styles.demandDraft} aria-labelledby="driving-draft-heading"><h3 id="driving-draft-heading">{t('Ask one parent about a meetup', 'בירור עם הורה אחד לגבי מפגש')}</h3><p className={styles.hint}>{t('Prepare an optional driving request about this parent’s own children. No group message, offer change or send is made here.', 'הכינו בקשה להסעה מרצון עבור הילדים של ההורה הזה בלבד. לא נוצרת כאן הודעה קבוצתית, שינוי בהצעה או שליחה.')}</p>
        <div className={styles.grid}><Field label={t('Parent for this draft', 'הורה לטיוטה הזאת')}><select aria-label={t('Parent for this draft', 'הורה לטיוטה הזאת')} value={householdId} onChange={event => { setHousehold(event.target.value); change(); }}><option value="">{t('Choose a parent', 'בחירת הורה')}</option>{parents.map(id => <option key={id} value={id}>{state.households.find(family => family.id === id)?.profile.guardianName}</option>)}</select></Field><Field label={t('Proposed meetup', 'נקודת מפגש מוצעת')}><input aria-label={t('Proposed meetup', 'נקודת מפגש מוצעת')} value={meetup} maxLength={160} onChange={event => { setMeetup(event.target.value); change(); }} /></Field></div>
        <p className={styles.hint}>{t('A missing or unconfirmed WhatsApp number stays as a copy preview. The parent can confirm this channel and number in their household contact preferences.', 'מספר וואטסאפ חסר או לא מאושר משאיר תצוגה להעתקה בלבד. ההורה יכול לאשר את הערוץ והמספר בהעדפות הקשר של משק הבית.')}{contacts?.find(item => item.householdId === householdId)?.whatsappAllowed === false && <> {t('No current WhatsApp confirmation is recorded.', 'לא תועד אישור וואטסאפ נוכחי.')}</>}</p>
        <Field label={t('Private draft · not sent', 'טיוטה פרטית · לא נשלחה')}><textarea aria-label={t('Private draft · not sent', 'טיוטה פרטית · לא נשלחה')} className={styles.draftPreview} rows={8} readOnly value={preview ?? ''} placeholder={t('Choose a parent and proposed meetup to preview the message.', 'בחרו הורה ונקודת מפגש מוצעת כדי להציג את ההודעה.')} /></Field>
        <div className={styles.actions}><button type="button" className={styles.secondary} disabled={!preview || disabled} onClick={() => void copy()}>{t('Copy draft', 'העתקת טיוטה')}</button><button type="button" className={styles.secondary} disabled={!draft || checking || disabled} onClick={() => void prepare()}>{checking ? t('Checking permission…', 'בודקים הרשאה…') : t('Check WhatsApp permission', 'בדיקת הרשאת וואטסאפ')}</button>{href && !disabled && <a className={styles.primary} href={href} target="_blank" rel="noreferrer noopener">{t('Open WhatsApp draft', 'פתיחת טיוטה בוואטסאפ')}</a>}</div>
        {message && <p className={styles.hint} role="status" aria-live="polite">{message}</p>}
      </section>
    </>}
  </div>;
}
