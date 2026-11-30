'use client';

import {
  cloneElement,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  TRIP_TIME_ZONE,
  isCurrentTripChildEligible,
  type TripHousehold,
  type TripOffer,
  type TripState,
} from './contract.ts';
import {
  changeDay,
  changeMonth,
  monthDays,
  newYorkDate,
  parentCalendarItems,
  parentMoneySummary,
  validParentDate,
  type ParentCalendarItem,
  type ParentGroupSummary,
  type ParentStatus,
} from './parent-model.ts';
import styles from './parent-dashboard.module.css';
import { STANDARD_TRIP_TERMS } from './catalogue.ts';
import { ParentGroupProgress } from './parent-group-progress.tsx';
import { ParentPublishedWeeks } from './parent-weeks.tsx';
import type { TripWeekBundle } from './week-contract.ts';

type Locale = 'en' | 'he';
type Tab = 'trips' | 'kids' | 'payments' | 'leadership';
type Season = 'all' | 'midwinter' | 'pesach' | 'summer';
type Props = {
  locale: Locale;
  state: TripState;
  household: TripHousehold;
  observedAt: string;
  disabled: boolean;
  householdPanel: ReactNode;
  requestPanel: ReactNode;
  paymentsPanel: ReactNode;
  feedback?: ReactNode;
  attention: boolean;
  recognition?: ReactElement<{ childId?: string; departureId?: string }>;
  renderWeekPurchase: (bundle: TripWeekBundle) => ReactNode;
  renderOffer: (offer: TripOffer) => ReactNode;
  onWeekRequest: (input: {
    weekId: string;
    weekRevision: number;
    dates: string[];
    childIds: string[];
    note: string;
  }) => Promise<void>;
  onWeekWithdraw: (id: string) => Promise<void>;
  onNewRequest: (date: string) => void;
  onEditRequest: (id: string) => void;
  onChooseMeeting: (input: {
    requestId: string;
    departureId: string;
    meetingId: string;
    mode: 'add' | 'replace';
  }) => Promise<void>;
  onRefresh: () => void;
};
const statusCopy: Record<ParentStatus, [string, string, string, string]> = {
  requested: ['Requested · free', 'התבקש · ללא תשלום', 'blue', '○'],
  offered: ['Offer available', 'הצעה זמינה', 'amber', '◇'],
  due: ['Payment due', 'ממתין לתשלום', 'amber', '◷'],
  paid_forming: ['Paid · group forming', 'שולם · הקבוצה מתגבשת', 'purple', '◒'],
  confirmed: ['Confirmed', 'מאושר', 'green', '✓'],
  available: ['Available', 'זמין', 'neutral', '+'],
  waitlisted: ['Waitlisted', 'ברשימת המתנה', 'neutral', '≋'],
  expired: ['Expired', 'פג תוקף', 'muted', '—'],
  withdrawn: ['Withdrawn', 'נמשכה', 'muted', '—'],
  cancelled: ['Cancelled', 'בוטל', 'muted', '—'],
  review: ['Review required', 'נדרשת בדיקה', 'amber', '!'],
  cancellation_pending: ['Cancellation pending', 'ביטול בטיפול', 'amber', '◷'],
  alternative_chosen: ['Another date chosen', 'נבחר תאריך אחר', 'muted', '—'],
  completed: ['Completed', 'הושלם', 'muted', '✓'],
};
export function ParentStatusLabel({ status, locale }: { status: ParentStatus; locale: Locale }) {
  const copy = statusCopy[status];
  return (
    <span className={styles.status} data-tone={copy[2]}>
      <span aria-hidden="true">{copy[3]}</span>
      {copy[locale === 'he' ? 1 : 0]}
    </span>
  );
}
function Icon({ kind }: { kind: Tab }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === 'trips' ? (
        <>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M7 3v4m10-4v4M3 11h18M8 15h1m6 0h1M8 18h1" />
        </>
      ) : kind === 'kids' ? (
        <>
          <circle cx="9" cy="7" r="3" />
          <path d="M3 21v-4a6 6 0 0 1 12 0v4m1-17a3 3 0 0 1 0 6m5 11v-4a6 6 0 0 0-4-5" />
        </>
      ) : kind === 'payments' ? (
        <>
          <rect x="2" y="5" width="20" height="15" rx="2" />
          <path d="M2 10h20m-15 5h4" />
        </>
      ) : (
        <>
          <path d="m12 3 3 6 6 1-4.5 4.5 1 6.5-5.5-3-5.5 3 1-6.5L3 10l6-1z" />
        </>
      )}
    </svg>
  );
}
function CalendarDialog({
  title,
  closeLabel,
  onClose,
  children,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.showModal();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      aria-labelledby="trip-dialog-title"
    >
      <div className={styles.dialogHead}>
        <h2 id="trip-dialog-title">{title}</h2>
        <button type="button" onClick={onClose} aria-label={closeLabel} autoFocus>
          ×
        </button>
      </div>
      <div className={styles.dialogContent}>{children}</div>
    </dialog>
  );
}
export function ParentTripsDashboard(props: Props) {
  const { locale, state, household, observedAt, disabled } = props,
    t = (en: string, he: string) => (locale === 'he' ? he : en);
  const now = new Date(observedAt),
    today = newYorkDate(now),
    items = parentCalendarItems(state, household, now),
    moneySummary = parentMoneySummary(state, household.id, now);
  const [initial] = useState(() => {
    const query = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search),
      first = items.find((item) => item.date >= today)?.date ?? today;
    const date = validParentDate(query.get('date')) ? query.get('date')! : first,
      month = validParentDate(query.get('month') + '-01') ? query.get('month')! : date.slice(0, 7);
    return {
      date,
      month,
      tab: (['trips', 'kids', 'payments', 'leadership'].includes(query.get('tab') ?? '')
        ? query.get('tab')
        : 'trips') as Tab,
      view: query.get('view') === 'agenda' ? 'agenda' : 'month',
      season: (['midwinter', 'pesach', 'summer'].includes(query.get('season') ?? '')
        ? query.get('season')
        : 'all') as Season,
    };
  });
  const [tab, setTab] = useState<Tab>(initial.tab),
    [date, setDate] = useState(initial.date),
    [month, setMonth] = useState(initial.month),
    [view, setView] = useState(initial.view),
    [season, setSeason] = useState<Season>(initial.season);
  const [detailId, setDetailId] = useState<string | null>(null),
    [requestOpen, setRequestOpen] = useState(false),
    [monthOpen, setMonthOpen] = useState(false),
    [recognitionChild, setRecognitionChild] = useState('');
  const tabScroll = useRef<Partial<Record<Tab, number>>>({});
  const feedback = useRef<HTMLDivElement>(null);
  const calendar = useRef<HTMLDivElement>(null),
    mainHeading = useRef<HTMLHeadingElement>(null),
    lastTab = useRef(tab);
  const formatDate = (value: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'full' }) =>
    new Intl.DateTimeFormat(locale === 'he' ? 'he-IL' : 'en-US', { timeZone: 'UTC', ...options }).format(
      new Date(value + 'T12:00:00Z'),
    );
  const money = (minor: number) =>
    new Intl.NumberFormat(locale === 'he' ? 'he-IL' : 'en-US', { style: 'currency', currency: 'USD' }).format(
      minor / 100,
    );
  const filtered = items.filter((item) => season === 'all' || item.season === season),
    selected = filtered.filter((item) => item.date === date),
    detail = items.find((item) => item.id === detailId);
  const names = (item: ParentCalendarItem) =>
    item.childIds
      .map((id) => household.children.find((child) => child.id === id)?.name)
      .filter(Boolean)
      .join(', ');
  const itemTitle = (item: ParentCalendarItem) =>
    item.title === 'local'
      ? t('Fishing trip request', 'בקשה לטיול דיג')
      : item.title === 'keys'
        ? t('Florida Keys request', 'בקשה לפלורידה קיז')
        : item.title;
  const tabs: { id: Tab; en: string; he: string }[] = [
    { id: 'trips', en: 'Trips', he: 'טיולים' },
    { id: 'kids', en: 'Kids', he: 'ילדים' },
    { id: 'payments', en: 'Payments', he: 'תשלומים' },
    { id: 'leadership', en: 'Leadership', he: 'מנהיגות' },
  ];
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', tab);
    url.searchParams.set('date', date);
    url.searchParams.set('month', month);
    url.searchParams.set('view', view);
    if (season === 'all') url.searchParams.delete('season');
    else url.searchParams.set('season', season);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, [tab, date, month, view, season]);
  useEffect(() => {
    if (lastTab.current !== tab) {
      mainHeading.current?.focus({ preventScroll: true });
      lastTab.current = tab;
    }
  }, [tab]);
  useEffect(() => {
    if (props.attention) {
      feedback.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
      feedback.current?.focus({ preventScroll: true });
    }
  }, [props.attention]);
  function selectDate(next: string, focus = false) {
    setDate(next);
    setMonth(next.slice(0, 7));
    if (focus)
      requestAnimationFrame(() =>
        calendar.current?.querySelector<HTMLButtonElement>(`button[data-date="${next}"]`)?.focus(),
      );
  }
  function calendarKey(event: KeyboardEvent<HTMLButtonElement>, value: string) {
    let next: string | undefined;
    const weekday = new Date(value + 'T12:00:00Z').getUTCDay();
    switch (event.key) {
      case 'ArrowLeft':
        next = changeDay(value, locale === 'he' ? 1 : -1);
        break;
      case 'ArrowRight':
        next = changeDay(value, locale === 'he' ? -1 : 1);
        break;
      case 'ArrowUp':
        next = changeDay(value, -7);
        break;
      case 'ArrowDown':
        next = changeDay(value, 7);
        break;
      case 'Home':
        next = changeDay(value, -weekday);
        break;
      case 'End':
        next = changeDay(value, 6 - weekday);
        break;
      case 'PageUp':
        next = changeMonth(value.slice(0, 7), -1) + '-01';
        break;
      case 'PageDown':
        next = changeMonth(value.slice(0, 7), 1) + '-01';
        break;
      default:
        return;
    }
    event.preventDefault();
    selectDate(next, true);
  }
  function openRequest(requestId?: string) {
    setDetailId(null);
    if (requestId) props.onEditRequest(requestId);
    else props.onNewRequest(date);
    setRequestOpen(true);
  }
  const selectedBundle = detail?.offerId
    ? state.weekBundles?.find((bundle) => bundle.componentOfferIds.includes(detail.offerId!))
    : undefined;
  const summary = (item: ParentCalendarItem) => (
    <>
      <div className={styles.cardTitle}>
        <strong>{itemTitle(item)}</strong>
        <span aria-hidden="true">↗</span>
      </div>
      {names(item) && <p>{names(item)}</p>}
      <div className={styles.marks}>
        {item.marks.map((mark, index) => (
          <span key={index}>
            {item.marks.length > 1 && mark.childId && (
              <small>{household.children.find((child) => child.id === mark.childId)?.name}: </small>
            )}
            <ParentStatusLabel status={mark.status} locale={locale} />
          </span>
        ))}
      </div>
      {item.group && <ParentGroupProgress group={item.group} locale={locale} compact />}
    </>
  );
  return (
    <div className={styles.dashboard}>
      <nav className={styles.navigation} aria-label={t('Fishing family navigation', 'ניווט משפחתי באקדמיה לדיג')}>
        {tabs.map((item) => (
          <button
            type="button"
            key={item.id}
            aria-label={item.id === 'leadership' ? t('Leadership Board', 'לוח מנהיגות') : undefined}
            aria-current={tab === item.id ? 'page' : undefined}
            onClick={() => {
              tabScroll.current[tab] = window.scrollY;
              setTab(item.id);
              requestAnimationFrame(() =>
                window.scrollTo({ top: tabScroll.current[item.id] ?? 0, behavior: 'instant' }),
              );
            }}
          >
            <Icon kind={item.id} />
            <span>{t(item.en, item.he)}</span>
            {item.id === 'payments' && moneySummary.due > 0 && (
              <span className={styles.navDot} aria-label={t('Payment due', 'ממתין לתשלום')} />
            )}
          </button>
        ))}
      </nav>
      {!detail && !requestOpen && props.feedback && (
        <div ref={feedback} tabIndex={-1}>
          {props.feedback}
        </div>
      )}
      <div className={styles.pageHead}>
        <div>
          <p className={styles.kicker}>{t('Your Fishing Academy', 'האקדמיה לדיג שלכם')}</p>
          <h1 ref={mainHeading} tabIndex={-1}>
            {tab === 'leadership'
              ? t('Leadership Board', 'לוח מנהיגות')
              : t(tabs.find((item) => item.id === tab)!.en, tabs.find((item) => item.id === tab)!.he)}
          </h1>
        </div>
        <button type="button" className={styles.quiet} disabled={disabled} onClick={props.onRefresh}>
          {t('Refresh', 'רענון')} ↻
        </button>
      </div>
      <section hidden={tab !== 'trips'} aria-label={t('Trips calendar', 'לוח טיולים')} className={styles.tabPanel}>
        <div className={styles.toolbar}>
          <label>
            {t('Season', 'עונה')}
            <select
              aria-label={t('Season', 'עונה')}
              value={season}
              onChange={(event) => setSeason(event.target.value as Season)}
            >
              <option value="all">{t('All trips', 'כל הטיולים')}</option>
              <option value="midwinter">{t('Midwinter', 'חופשת החורף')}</option>
              <option value="pesach">{t('Pesach', 'פסח')}</option>
              <option value="summer">{t('Summer weeks', 'שבועות קיץ')}</option>
            </select>
          </label>
          <div className={styles.segment} aria-label={t('Calendar view', 'תצוגת לוח')}>
            <button type="button" aria-pressed={view === 'month'} onClick={() => setView('month')}>
              {t('Month', 'חודש')}
            </button>
            <button type="button" aria-pressed={view === 'agenda'} onClick={() => setView('agenda')}>
              {t('Agenda', 'רשימה')}
            </button>
          </div>
        </div>
        <div className={styles.calendarLayout}>
          <div className={styles.calendarCard}>
            <div className={styles.monthHead}>
              <button
                type="button"
                onClick={() => selectDate(changeMonth(month, -1) + '-01')}
                aria-label={t('Previous month', 'החודש הקודם')}
              >
                {locale === 'he' ? '›' : '‹'}
              </button>
              <button
                type="button"
                className={styles.monthChoose}
                onClick={() => setMonthOpen(true)}
                aria-label={t('Choose month', 'בחירת חודש')}
              >
                {formatDate(month + '-01', { month: 'long', year: 'numeric' })} <span aria-hidden="true">⌄</span>
              </button>
              <button
                type="button"
                onClick={() => selectDate(changeMonth(month, 1) + '-01')}
                aria-label={t('Next month', 'החודש הבא')}
              >
                {locale === 'he' ? '‹' : '›'}
              </button>
            </div>
            <div className={styles.dateTools}>
              <button type="button" onClick={() => selectDate(today)}>
                {t('Today', 'היום')}
              </button>
              <label>
                {t('Go to date', 'מעבר לתאריך')}
                <input
                  type="date"
                  min="2000-01-01"
                  max="2099-12-31"
                  value={date}
                  onChange={(event) => {
                    if (validParentDate(event.target.value)) selectDate(event.target.value);
                  }}
                />
              </label>
            </div>
            {view === 'month' ? (
              <>
                <div className={styles.weekdays}>
                  {Array.from({ length: 7 }, (_, i) => (
                    <span key={i}>{formatDate(changeDay('2026-11-29', i), { weekday: 'narrow' })}</span>
                  ))}
                </div>
                <div
                  className={styles.days}
                  ref={calendar}
                  role="group"
                  aria-label={formatDate(month + '-01', { month: 'long', year: 'numeric' })}
                >
                  {monthDays(month).map((day) => {
                    const dayItems = filtered.filter((item) => item.date === day),
                      statuses = [...new Set(dayItems.flatMap((item) => item.marks.map((mark) => mark.status)))];
                    return (
                      <button
                        type="button"
                        key={day}
                        data-date={day}
                        data-outside={day.slice(0, 7) !== month || undefined}
                        aria-pressed={day === date}
                        aria-current={day === today ? 'date' : undefined}
                        tabIndex={day === date ? 0 : -1}
                        onClick={() => selectDate(day)}
                        onKeyDown={(event) => calendarKey(event, day)}
                        aria-label={
                          formatDate(day) +
                          (statuses.length
                            ? ' · ' + statuses.map((status) => statusCopy[status][locale === 'he' ? 1 : 0]).join(', ')
                            : '')
                        }
                      >
                        <span>{Number(day.slice(-2))}</span>
                        <span className={styles.dots} aria-hidden="true">
                          {statuses.slice(0, 4).map((status) => (
                            <i key={status} data-tone={statusCopy[status][2]} />
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className={styles.agenda}>
                {filtered.filter((item) => item.date.slice(0, 7) === month).length ? (
                  filtered
                    .filter((item) => item.date.slice(0, 7) === month)
                    .map((item) => (
                      <button
                        className={styles.tripCard}
                        key={item.id}
                        type="button"
                        onClick={() => {
                          selectDate(item.date);
                          setDetailId(item.id);
                        }}
                      >
                        <small>{formatDate(item.date, { weekday: 'short', month: 'short', day: 'numeric' })}</small>
                        {summary(item)}
                      </button>
                    ))
                ) : (
                  <p className={styles.empty}>
                    {t('No trips or saved requests this month.', 'אין טיולים או בקשות שמורות בחודש זה.')}
                  </p>
                )}
              </div>
            )}
            <details className={styles.legend}>
              <summary>{t('Calendar key', 'מקרא הלוח')}</summary>
              <div>
                {(
                  [
                    'requested',
                    'offered',
                    'due',
                    'paid_forming',
                    'confirmed',
                    'available',
                    'waitlisted',
                    'expired',
                  ] as ParentStatus[]
                ).map((status) => (
                  <ParentStatusLabel key={status} status={status} locale={locale} />
                ))}
              </div>
            </details>
          </div>
          <section className={styles.dayPanel} aria-labelledby="selected-day">
            <div>
              <p className={styles.kicker}>{t('Selected day', 'התאריך שנבחר')}</p>
              <h2 id="selected-day" aria-live="polite">
                {formatDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}
              </h2>
            </div>
            {selected.length ? (
              selected.map((item) => (
                <button type="button" className={styles.tripCard} key={item.id} onClick={() => setDetailId(item.id)}>
                  {summary(item)}
                </button>
              ))
            ) : (
              <p className={styles.empty}>
                {season !== 'all'
                  ? t(
                      'No published dates or saved requests in this season for this day.',
                      'אין תאריכים שפורסמו או בקשות שמורות בעונה זו ליום זה.',
                    )
                  : t(
                      'No trip or saved request for this day. You can save free interest.',
                      'אין טיול או בקשה שמורה ליום זה. אפשר לשמור התעניינות ללא תשלום.',
                    )}
              </p>
            )}
            <button type="button" className={styles.primary} disabled={disabled} onClick={() => openRequest()}>
              {t('Request dates · free', 'בקשת תאריכים · ללא תשלום')}
            </button>
            <p className={styles.note}>
              {t(
                'A request holds no place. Payment and final departure confirmation are separate. All times are New York time.',
                'בקשה אינה שומרת מקום. תשלום ואישור סופי ליציאה הם שלבים נפרדים. כל הזמנים לפי שעון ניו יורק.',
              )}
            </p>
          </section>
        </div>
        {(season === 'all' || season === 'summer') && (
          <ParentPublishedWeeks
            state={state}
            household={household}
            locale={locale}
            month={month}
            disabled={disabled}
            onRequest={props.onWeekRequest}
            onWithdraw={props.onWeekWithdraw}
          />
        )}
      </section>
      <section hidden={tab !== 'kids'} className={styles.tabPanel} aria-label={t('Your children', 'הילדים שלכם')}>
        {props.householdPanel}
        {household.children.length > 0 && (
          <section className={styles.panel}>
            <h2>{t('Each child’s trips & recognition', 'הטיולים וההכרה של כל ילד')}</h2>
            <label className={styles.childSelect}>
              {t('Child', 'ילד')}
              <select
                aria-label={t('Child', 'ילד')}
                value={recognitionChild || household.children[0]!.id}
                onChange={(event) => setRecognitionChild(event.target.value)}
              >
                {household.children.map((child) => (
                  <option key={child.id} value={child.id}>
                    {child.name}
                  </option>
                ))}
              </select>
            </label>
            {items
              .filter((item) => item.childIds.includes(recognitionChild || household.children[0]!.id))
              .map((item) => (
                <button type="button" className={styles.tripCard} key={item.id} onClick={() => setDetailId(item.id)}>
                  <small>{formatDate(item.date, { month: 'short', day: 'numeric', year: 'numeric' })}</small>
                  {summary(item)}
                </button>
              ))}
            {props.recognition &&
              cloneElement(props.recognition, { childId: recognitionChild || household.children[0]!.id })}
          </section>
        )}
      </section>
      <section
        hidden={tab !== 'payments'}
        className={styles.tabPanel}
        aria-label={t('Family payments', 'תשלומי המשפחה')}
      >
        <div className={styles.balances}>
          <div>
            <span>{t('Accepted trips · due now', 'טיולים שהתקבלו · לתשלום כעת')}</span>
            <strong>
              <bdi>{money(moneySummary.due)}</bdi>
            </strong>
          </div>
          <div>
            <span>{t('Household credit', 'זיכוי משפחתי')}</span>
            <strong>
              <bdi>{money(moneySummary.credit)}</bdi>
            </strong>
          </div>
          <div>
            <span>{t('Actual payments received', 'תשלומים שהתקבלו בפועל')}</span>
            <strong>
              <bdi>{money(moneySummary.received)}</bdi>
            </strong>
          </div>
        </div>
        {moneySummary.review > 0 && (
          <p className={styles.callout}>
            {t('Recorded balance awaiting review · payment is paused', 'יתרה רשומה הממתינה לבדיקה · התשלום מושהה')}:{' '}
            <bdi>{money(moneySummary.review)}</bdi>
          </p>
        )}
        {moneySummary.unapplied > 0 && (
          <p className={styles.callout}>
            {t('Received and awaiting allocation or review', 'התקבל וממתין לשיוך או לבדיקה')}:{' '}
            <bdi>{money(moneySummary.unapplied)}</bdi>
          </p>
        )}
        <p className={styles.note}>
          {t(
            'Free requests and alternative dates are not money owed. Exact offers and their payment history are below.',
            'בקשות חינמיות ותאריכים חלופיים אינם חוב. ההצעות המדויקות והיסטוריית התשלום מוצגות בהמשך.',
          )}
        </p>
        {props.paymentsPanel}
      </section>
      <section
        hidden={tab !== 'leadership'}
        className={styles.tabPanel}
        aria-label={t('Leadership board', 'לוח מנהיגות')}
      >
        {props.recognition ?? (
          <div className={styles.panel}>
            <h2>{t('Leadership & shared moments', 'מנהיגות ורגעים משותפים')}</h2>
            <p>
              {t(
                'Issued recognition and permitted trip photos will appear here.',
                'כאן יוצגו הכרה שהוענקה ותמונות טיול שאושרו להצגה.',
              )}
            </p>
          </div>
        )}
      </section>
      {detail && (
        <CalendarDialog
          closeLabel={t('Close', 'סגירה')}
          title={t('Trip details', 'פרטי הטיול')}
          onClose={() => setDetailId(null)}
        >
          {props.feedback && (
            <div ref={feedback} tabIndex={-1}>
              {props.feedback}
            </div>
          )}
          <p className={styles.kicker}>{formatDate(detail.date)}</p>
          {detail.offerId ? (
            <>
              {selectedBundle
                ? props.renderWeekPurchase(selectedBundle)
                : props.renderOffer(state.offers.find((offer) => offer.id === detail.offerId)!)}
              <a
                className={styles.relatedTrips}
                href={`/${locale}/florida#past-trips`}
                target="_blank"
                rel="noreferrer"
              >
                {t('View the public Past Trips gallery', 'לגלריית הטיולים הקודמים באתר הציבורי')} ↗
              </a>
              {props.recognition &&
                cloneElement(props.recognition, { ...(detail.departureId ? { departureId: detail.departureId } : {}) })}
            </>
          ) : (
            <>
              {summary(detail)}
              {detail.group && (
                <GroupDetails
                  key={detail.group.departureId}
                  group={detail.group}
                  household={household}
                  state={state}
                  locale={locale}
                  disabled={disabled}
                  onChooseMeeting={props.onChooseMeeting}
                  onNewRequest={() => openRequest()}
                />
              )}
              {detail.requestId && (
                <>
                  <p className={styles.note}>
                    {t(
                      'This is saved interest, with no charge or reserved place.',
                      'זוהי התעניינות שמורה, ללא חיוב או מקום שמור.',
                    )}
                  </p>
                  <button
                    type="button"
                    className={styles.primary}
                    disabled={disabled}
                    onClick={() => openRequest(detail.requestId)}
                  >
                    {t('Review or edit request', 'בדיקה או עריכה של הבקשה')}
                  </button>
                </>
              )}
            </>
          )}
        </CalendarDialog>
      )}
      {monthOpen && (
        <CalendarDialog
          closeLabel={t('Close', 'סגירה')}
          title={t('Choose month', 'בחירת חודש')}
          onClose={() => setMonthOpen(false)}
        >
          <form
            className={styles.meetingForm}
            onSubmit={(event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget),
                next = String(values.get('year')) + '-' + String(values.get('month')).padStart(2, '0') + '-01';
              if (validParentDate(next)) {
                selectDate(next);
                setMonthOpen(false);
              }
            }}
          >
            <label>
              {t('Month', 'חודש')}
              <select name="month" defaultValue={Number(month.slice(5))}>
                {Array.from({ length: 12 }, (_, index) => (
                  <option key={index} value={index + 1}>
                    {formatDate(`2026-${String(index + 1).padStart(2, '0')}-01`, { month: 'long' })}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Year', 'שנה')}
              <input
                name="year"
                type="number"
                inputMode="numeric"
                min="2000"
                max="2099"
                required
                defaultValue={Number(month.slice(0, 4))}
              />
            </label>
            <button className={styles.primary} type="submit">
              {t('Show month', 'הצגת החודש')}
            </button>
          </form>
        </CalendarDialog>
      )}
      {requestOpen && (
        <CalendarDialog
          closeLabel={t('Close', 'סגירה')}
          title={t('Request dates', 'בקשת תאריכים')}
          onClose={() => setRequestOpen(false)}
        >
          {props.feedback && (
            <div ref={feedback} tabIndex={-1}>
              {props.feedback}
            </div>
          )}
          {props.requestPanel}
        </CalendarDialog>
      )}
    </div>
  );
}

function GroupDetails({
  group,
  household,
  state,
  locale,
  disabled,
  onChooseMeeting,
  onNewRequest,
}: {
  group: ParentGroupSummary;
  household: TripHousehold;
  state: TripState;
  locale: Locale;
  disabled: boolean;
  onChooseMeeting: Props['onChooseMeeting'];
  onNewRequest: () => void;
}) {
  const t = (en: string, he: string) => (locale === 'he' ? he : en),
    time = (value: string) =>
      new Intl.DateTimeFormat(locale === 'he' ? 'he-IL' : 'en-US', {
        timeZone: TRIP_TIME_ZONE,
        timeStyle: 'short',
      }).format(new Date(value));
  const compatible = household.availability.filter(
    (request) =>
      request.status === 'interested' &&
      household.children.some((child) => child.id === request.childId && isCurrentTripChildEligible(child)) &&
      request.options.some((option) => option.date === group.date && option.kind === group.kind) &&
      !state.offers.some(
        (offer) =>
          offer.acceptedAt &&
          offer.children.some(
            (child) =>
              child.childId === request.childId &&
              child.status !== 'cancelled' &&
              ((request.selection === 'any' && child.requestGroupIds.includes(request.id)) ||
                (Date.parse(offer.snapshot.departureAt) < Date.parse(group.returnAt) &&
                  Date.parse(group.departureAt) < Date.parse(offer.snapshot.returnAt))),
          ),
      ),
  );
  const [requestId, setRequestId] = useState(compatible[0]?.id ?? ''),
    [meetingId, setMeetingId] = useState(group.meetings[0]?.id ?? ''),
    [mode, setMode] = useState<'add' | 'replace'>('add'),
    [error, setError] = useState('');
  const meeting = group.meetings.find((item) => item.id === meetingId);
  return (
    <div className={styles.groupDetails}>
      {group.catalogueId === STANDARD_TRIP_TERMS.id && (
        <p className={styles.callout}>
          {t(
            'Full-Day Fishing Trip · approximately six hours fishing and eight hours overall. Bait, rod use and transport are included; your exact meeting and times are below.',
            'טיול דיג ליום שלם · כשש שעות דיג וכשמונה שעות בסך הכול. פיתיון, שימוש בחכה והסעה כלולים; נקודת המפגש והזמנים המדויקים מוצגים בהמשך.',
          )}
        </p>
      )}
      {group.venue && (
        <p>
          <strong>{t('Fishing venue', 'מקום הדיג')}</strong>
          <br />
          {group.venue}
        </p>
      )}
      <dl>
        <div>
          <dt>{t('Overall trip', 'משך הטיול הכולל')}</dt>
          <dd>
            <bdi>
              {time(group.departureAt)} – {time(group.returnAt)}
            </bdi>
          </dd>
        </div>
        <div>
          <dt>{t('Fishing', 'דיג')}</dt>
          <dd>
            <bdi>
              {time(group.fishingStartAt)} – {time(group.fishingEndAt)}
            </bdi>
          </dd>
        </div>
      </dl>
      <ParentGroupProgress group={group} locale={locale} />
      <p className={styles.note}>
        {t(
          'A group reaching its minimum still needs the owner’s final departure confirmation.',
          'גם קבוצה שהגיעה למינימום זקוקה לאישור סופי של המנהל ליציאה.',
        )}
      </p>
      {group.meetings.map((item) => (
        <p key={item.id}>
          <strong>{item.label}</strong> ·{' '}
          {item.mode === 'dropoff'
            ? t('Parent drop-off / pickup', 'הגעה ואיסוף עצמאיים')
            : t('Transport meeting', 'מפגש להסעה')}
          <br />
          <bdi>
            {time(item.meetAt)} – {time(item.collectAt)}
          </bdi>{' '}
          · {t('New York', 'ניו יורק')}
        </p>
      ))}
      {!group.offerable || !group.capacityVerified ? (
        <p className={styles.callout}>
          {t(
            'This group is still being planned. You can keep free interest; no place is offered yet.',
            'הקבוצה עדיין בתכנון. אפשר לשמור התעניינות חינמית; עדיין לא מוצע מקום.',
          )}
        </p>
      ) : compatible.length ? (
        <form
          className={styles.meetingForm}
          onSubmit={(event) => {
            event.preventDefault();
            setError('');
            void onChooseMeeting({ requestId, departureId: group.departureId, meetingId, mode }).catch(() =>
              setError(t('Could not save. Refresh and review your request.', 'לא ניתן לשמור. רעננו ובדקו את הבקשה.')),
            );
          }}
        >
          <h4>{t('Voluntary meeting preference', 'העדפת נקודת מפגש מרצון')}</h4>
          <label>
            {t('Saved request', 'בקשה שמורה')}
            <select
              aria-label={t('Saved request', 'בקשה שמורה')}
              value={requestId}
              onChange={(event) => setRequestId(event.target.value)}
            >
              {compatible.map((request) => (
                <option key={request.id} value={request.id}>
                  {household.children.find((child) => child.id === request.childId)?.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Meeting option', 'אפשרות מפגש')}
            <select
              aria-label={t('Meeting option', 'אפשרות מפגש')}
              value={meetingId}
              onChange={(event) => setMeetingId(event.target.value)}
            >
              {group.meetings.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label} · {time(item.meetAt)} – {time(item.collectAt)}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>{t('How should this affect your preference?', 'כיצד לעדכן את ההעדפה?')}</legend>
            <label>
              <input type="radio" name="meeting-mode" checked={mode === 'add'} onChange={() => setMode('add')} />
              {t('Add this option; keep my original choices', 'הוספת אפשרות זו ושמירת הבחירות המקוריות')}
            </label>
            <label>
              <input
                type="radio"
                name="meeting-mode"
                checked={mode === 'replace'}
                onChange={() => setMode('replace')}
              />
              {t('Replace my meeting choices for this date', 'החלפת אפשרויות המפגש שלי לתאריך זה')}
            </label>
          </fieldset>
          <p className={styles.note}>
            {t(
              'This changes free interest only. It does not move an accepted booking, reserve a seat, charge money or send a message.',
              'העדכון משנה התעניינות חינמית בלבד. הוא אינו מעביר הזמנה שהתקבלה, שומר מקום, מחייב תשלום או שולח הודעה.',
            )}
          </p>
          {error && <p role="alert">{error}</p>}
          <button
            type="submit"
            className={styles.primary}
            disabled={
              disabled ||
              group.remainingActivityPlaces === 0 ||
              (meeting?.mode === 'transport' && group.remainingTransportPlaces === 0)
            }
          >
            {t('Save my meeting preference', 'שמירת העדפת המפגש שלי')}
          </button>
        </form>
      ) : (
        <button type="button" className={styles.primary} disabled={disabled} onClick={onNewRequest}>
          {t('Save free interest first', 'שמירת התעניינות חינמית תחילה')}
        </button>
      )}
    </div>
  );
}
