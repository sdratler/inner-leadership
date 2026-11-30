'use client';
import { useState } from 'react';
import type { TripHousehold, TripState } from './contract.ts';
import type { PublishedTripWeek } from './week-catalogue.ts';
import { TRIP_TIME_ZONE } from './contract.ts';
import styles from './parent-dashboard.module.css';

export type ParentWeekState = TripState & { publishedWeeks?: PublishedTripWeek[] };
export function ParentPublishedWeeks({
  state,
  household,
  locale,
  month,
  disabled,
  onRequest,
  onWithdraw,
}: {
  state: ParentWeekState;
  household: TripHousehold;
  locale: 'en' | 'he';
  month: string;
  disabled: boolean;
  onRequest: (input: {
    weekId: string;
    weekRevision: number;
    dates: string[];
    childIds: string[];
    note: string;
  }) => Promise<void>;
  onWithdraw: (id: string) => Promise<void>;
}) {
  const t = (en: string, he: string) => (locale === 'he' ? he : en);
  const weeks = (state.publishedWeeks ?? []).filter(
    (week) =>
      week.startDate.slice(0, 7) === month || week.components.some((component) => component.date.slice(0, 7) === month),
  );
  const interests = (household.weekInterests ?? []).filter(
    (interest) => interest.startDate.slice(0, 7) === month || interest.dates.some((date) => date.slice(0, 7) === month),
  );
  if (!weeks.length && !interests.length) return null;
  return (
    <section className={styles.panel} aria-labelledby="summer-weeks-title">
      <div>
        <p className={styles.kicker}>{t('Configured dates · one complete week', 'תאריכים מוגדרים · שבוע מלא אחד')}</p>
        <h2 id="summer-weeks-title">{t('Summer weeks', 'שבועות קיץ')}</h2>
      </div>
      {weeks.map((week) => (
        <WeekInterest
          key={week.id}
          week={week}
          household={household}
          locale={locale}
          disabled={disabled}
          onRequest={onRequest}
        />
      ))}
      {interests.map((interest) => (
        <article className={styles.weekInterest} key={interest.id}>
          <h3>{interest.title}</h3>
          <p>
            {interest.childIds
              .map((id) => household.children.find((child) => child.id === id)?.name)
              .filter(Boolean)
              .join(', ')}
          </p>
          <p>
            <bdi>{interest.dates.join(' · ')}</bdi>
          </p>
          <p className={styles.note}>
            {interest.status === 'interested'
              ? t(
                  'Requested · free. No place held and no payment due.',
                  'התבקש · ללא תשלום. אין מקום שמור או סכום לתשלום.',
                )
              : t('Request withdrawn', 'הבקשה נמשכה')}
          </p>
          {interest.note && <p>{interest.note}</p>}
          {interest.status === 'interested' && (
            <button
              type="button"
              className={styles.quiet}
              disabled={disabled}
              onClick={() => void onWithdraw(interest.id)}
            >
              {t('Withdraw week interest', 'משיכת ההתעניינות בשבוע')}
            </button>
          )}
        </article>
      ))}
    </section>
  );
}
function WeekInterest({
  week,
  household,
  locale,
  disabled,
  onRequest,
}: {
  week: PublishedTripWeek;
  household: TripHousehold;
  locale: 'en' | 'he';
  disabled: boolean;
  onRequest: (input: {
    weekId: string;
    weekRevision: number;
    dates: string[];
    childIds: string[];
    note: string;
  }) => Promise<void>;
}) {
  const t = (en: string, he: string) => (locale === 'he' ? he : en),
    [error, setError] = useState('');
  const money = (minor: number) =>
    new Intl.NumberFormat(locale === 'he' ? 'he-IL' : 'en-US', { style: 'currency', currency: 'USD' }).format(
      minor / 100,
    );
  const date = (value: string) =>
    new Intl.DateTimeFormat(locale === 'he' ? 'he-IL' : 'en-US', {
      timeZone: 'UTC',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(new Date(value + 'T12:00:00Z'));
  const time = (value: string) =>
    new Intl.DateTimeFormat(locale === 'he' ? 'he-IL' : 'en-US', {
      timeZone: TRIP_TIME_ZONE,
      timeStyle: 'short',
    }).format(new Date(value));
  const eligible = household.children.filter((child) => week.eligibleChildIds?.includes(child.id));
  const saved = household.weekInterests?.find(
    (interest) => interest.weekId === week.id && interest.status === 'interested',
  );
  return (
    <article className={styles.weekCard}>
      <div>
        <h3>{week.title}</h3>
        <p>
          {week.componentCount} {t('configured trip days', 'ימי טיול מוגדרים')} · {date(week.startDate)}
        </p>
      </div>
      {week.configured ? (
        <p>
          {t('First child', 'ילד ראשון')}:{' '}
          <strong>
            <bdi>{money(week.totalFirstMinor!)}</bdi>
          </strong>{' '}
          · {t('Second household child', 'ילד שני במשק הבית')}:{' '}
          <strong>
            <bdi>{money(week.totalSecondMinor!)}</bdi>
          </strong>
        </p>
      ) : (
        <p className={styles.callout}>
          {t(
            'Package sales are closed until exact prices and terms are configured. You can save free interest.',
            'מכירת השבוע סגורה עד להגדרת מחירים ותנאים מדויקים. אפשר לשמור התעניינות ללא תשלום.',
          )}
        </p>
      )}
      {week.configured && !week.available && (
        <p className={styles.callout}>
          {t(
            'A week offer is not available right now. You can still save free interest; it holds no place.',
            'הצעה לשבוע אינה זמינה כרגע. אפשר לשמור התעניינות חינמית; היא אינה שומרת מקום.',
          )}
        </p>
      )}
      {week.remainingPayingPlaces !== null && (
        <p className={styles.note}>
          {week.remainingPayingPlaces}{' '}
          {t(
            'places remain across every component day. A request does not reserve one.',
            'מקומות נותרו בכל ימי השבוע. בקשה אינה שומרת מקום.',
          )}
        </p>
      )}
      <details className={styles.weekDays}>
        <summary>{t('Exact dates, times & per-day prices', 'תאריכים, זמנים ומחירים לכל יום')}</summary>
        {week.components.map((component) => (
          <div key={component.departureId}>
            <strong>{date(component.date)}</strong>
            {component.venue && (
              <p>
                {t('Fishing venue', 'מקום הדיג')}: {component.venue}
              </p>
            )}
            <p>
              {component.pickupHubLabel} ·{' '}
              <bdi>
                {time(component.departureAt)} – {time(component.returnAt)}
              </bdi>
            </p>
            <p>
              {t('Fishing', 'דיג')}:{' '}
              <bdi>
                {time(component.fishingStartAt)} – {time(component.fishingEndAt)}
              </bdi>
            </p>
            {component.firstMinor !== null && (
              <p>
                {t('First / second child', 'ילד ראשון / שני')}:{' '}
                <bdi>
                  {money(component.firstMinor)} / {money(component.secondMinor!)}
                </bdi>
              </p>
            )}
          </div>
        ))}
      </details>
      {week.terms && (
        <p className={styles.note}>
          {week.terms.note}{' '}
          {t(
            'Any cancellation credit uses the actual paid value allocated to that component day.',
            'זיכוי ביטול מחושב לפי הסכום ששולם בפועל ושויך לאותו יום.',
          )}
        </p>
      )}
      {eligible.length ? (
        <form
          className={styles.meetingForm}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget),
              childIds = data.getAll('childId').map(String);
            if (!childIds.length) {
              setError(t('Select at least one child.', 'בחרו לפחות ילד אחד.'));
              return;
            }
            setError('');
            void onRequest({
              weekId: week.id,
              weekRevision: week.revision,
              dates: week.components.map((component) => component.date),
              childIds,
              note: String(data.get('note') ?? ''),
            });
          }}
        >
          <fieldset>
            <legend>{t('Children for free week interest', 'ילדים להתעניינות חינמית בשבוע')}</legend>
            {eligible.map((child) => (
              <label key={child.id}>
                <input
                  type="checkbox"
                  name="childId"
                  value={child.id}
                  defaultChecked={saved?.childIds.includes(child.id)}
                />
                {child.name}
              </label>
            ))}
          </fieldset>
          <label>
            {t('Note (optional)', 'הערה (רשות)')}
            <textarea name="note" maxLength={2000} defaultValue={saved?.note} />
          </label>
          {error && <p role="alert">{error}</p>}
          <p className={styles.note}>
            {t(
              'This saves interest in the whole configured week. An exact offer, acceptance, payment and each departure’s final confirmation remain separate. Third-child pricing is not configured.',
              'הפעולה שומרת התעניינות בשבוע המוגדר במלואו. הצעה מדויקת, קבלתה, תשלום ואישור סופי לכל יציאה הם שלבים נפרדים. מחיר לילד שלישי אינו מוגדר.',
            )}
          </p>
          <button type="submit" className={styles.primary} disabled={disabled}>
            {saved
              ? t('Update free week interest', 'עדכון ההתעניינות החינמית בשבוע')
              : t('Request this week · free', 'בקשת שבוע זה · ללא תשלום')}
          </button>
        </form>
      ) : (
        <p className={styles.note}>
          {t(
            'No eligible household child is available for every day of this week.',
            'אין ילד מתאים במשק הבית לכל ימי השבוע.',
          )}
        </p>
      )}
    </article>
  );
}
