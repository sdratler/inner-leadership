'use client';
import { useCallback, useEffect, useState } from 'react';
import type { TripCommand, TripDeparture, TripOwnerContact, TripState } from './contract.ts';
import { isCurrentTripChildEligible } from './contract.ts';
import { tripFormatLabel, tripSeasonLabel, STANDARD_CATALOGUE_ID } from './catalogue.ts';
import { departureMeetings } from './trip-meetings.ts';
import { isTripWeekPriced } from './week-engine.ts';
import { tripLocalFields, tripLocalInstant, tripMoneyToMinor } from './owner-catalogue-form.ts';
import { Check, Field, SaveForm, get, list, yes, type Translate } from './family-fields.tsx';
import shared from './workspace.module.css';
import styles from './owner-catalogue.module.css';

type Locale = 'en' | 'he';
type Command = (value: Record<string, unknown>) => Promise<void>;
const local = (instant?: string) => {
  if (!instant) return '';
  const value = tripLocalFields(instant);
  return value.date + 'T' + value.time;
};
const instant = (value: string) => tripLocalInstant(value.slice(0, 10), value.slice(11, 16));
const number = (form: FormData, name: string) => Number(get(form, name));

export function IndividualTripsOwnerCatalogue({
  locale,
  editingDepartureId,
  onSaved,
}: {
  locale: Locale;
  editingDepartureId?: string | null;
  onSaved?: () => void;
}) {
  const t: Translate = (en, he) => (locale === 'he' ? he : en);
  const [state, setState] = useState<TripState | null>(null),
    [contacts, setContacts] = useState<TripOwnerContact[]>([]);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [error, setError] = useState('');
  const [pending, setPending] = useState<TripCommand | null>(null);
  const reload = useCallback(async () => {
    const response = await fetch('/api/individual-trips', { cache: 'no-store' });
    const body = (await response.json()) as {
      data?: { role?: string; state?: TripState; contacts?: TripOwnerContact[] };
    };
    if (!response.ok || body.data?.role !== 'owner' || !body.data.state) {
      if ([401, 403].includes(response.status) || body.data?.role !== 'owner') setState(null);
      throw Error('OWNER_ACCESS_REQUIRED');
    }
    setState(body.data.state);
    setContacts(body.data.contacts ?? []);
  }, []);
  useEffect(() => {
    void Promise.resolve()
      .then(reload)
      .catch(() =>
        setError(
          locale === 'he'
            ? 'יש להיכנס לחשבון הבעלים כדי לטעון את ההגדרות.'
            : 'Sign in to the owner account to load these settings.',
        ),
      );
  }, [reload, locale]);
  function report(value: unknown) {
    const code = value instanceof Error ? value.message : '';
    setError(
      code.includes('LOCAL_TIME')
        ? t(
            'Check the New York dates and times. A missing or repeated daylight-saving hour needs a different time.',
            'בדקו את התאריכים והשעות בניו יורק. יש לבחור שעה אחרת אם השעה חסרה או מופיעה פעמיים במעבר שעון.',
          )
        : code === 'INVALID_PRICE'
          ? t(
              'Enter each actual USD price with up to two decimal places.',
              'יש להזין כל מחיר ממשי בדולרים, עם עד שתי ספרות אחרי הנקודה.',
            )
          : t(
              'The record was not saved. Check the fields, reload current records and try again.',
              'הרשומה לא נשמרה. בדקו את השדות, טענו את הרשומות העדכניות ונסו שוב.',
            ),
    );
  }
  async function post(command: TripCommand) {
    setBusy(true);
    setError('');
    setNotice('');
    let accepted = false,
      knownResponse = false,
      attemptedPost = false;
    try {
      const session = await fetch('/api/identity/session', { cache: 'no-store' }),
        sessionBody = (await session.json()) as { data?: { csrfToken?: string } };
      if (!session.ok || !sessionBody.data?.csrfToken) throw Error('OWNER_ACCESS_REQUIRED');
      attemptedPost = true;
      const response = await fetch('/api/individual-trips', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': sessionBody.data.csrfToken },
        body: JSON.stringify({ command }),
      });
      const body = (await response.json()) as { error?: { code?: string } };
      knownResponse = true;
      if (!response.ok) {
        setPending(null);
        throw Error(body.error?.code ?? 'SAVE_FAILED');
      }
      accepted = true;
      setPending(null);
      onSaved?.();
      await reload();
      setNotice(t('Saved. These are the current native records.', 'נשמר. אלו הרשומות העדכניות במערכת.'));
    } catch (value) {
      if (accepted)
        setError(
          t(
            'Saved, but the updated records could not be loaded. Reload to check them.',
            'נשמר, אך לא ניתן לטעון את הרשומות המעודכנות. טענו מחדש כדי לבדוק.',
          ),
        );
      else if (!knownResponse && attemptedPost) {
        setPending(command);
        setError(
          t(
            'The save result is unknown. Reload to check, or retry this same request safely.',
            'תוצאת השמירה אינה ידועה. טענו מחדש לבדיקה או נסו שוב את אותה בקשה.',
          ),
        );
      } else if (!attemptedPost) {
        setPending(null);
        setState(null);
        setError(t('Sign in to the owner account before saving.', 'יש להיכנס לחשבון הבעלים לפני שמירה.'));
      } else if (value instanceof Error && value.message === 'CONFLICT')
        setError(
          t(
            'Records changed or this trip is not ready for that action. Reload and review its dates, capacity and terms.',
            'הרשומות השתנו או שהטיול אינו מוכן לפעולה זו. טענו מחדש ובדקו את התאריכים, הקיבולת והתנאים.',
          ),
        );
      else report(value);
    } finally {
      setBusy(false);
    }
  }
  const command: Command = async (value) => {
    if (!state || busy) return;
    const input = { ...value, operationId: crypto.randomUUID(), expectedRevision: state.revision } as TripCommand;
    setPending(input);
    await post(input);
  };
  return (
    <section
      className={styles.panel}
      lang={locale}
      dir={locale === 'he' ? 'rtl' : 'ltr'}
      aria-label={t('Trip catalogue and seasonal weeks', 'קטלוג טיולים ושבועות עונתיים')}
    >
      <header>
        <h2>{t('Dated trips & summer weeks', 'טיולים מתוארכים ושבועות קיץ')}</h2>
        <p>
          {t(
            'Publish actual dates and arrangements. Free interest, reserved offers, payment and departure confirmation remain separate.',
            'פרסמו תאריכים וסידורים ממשיים. התעניינות חינמית, הצעות עם מקומות שמורים, תשלום ואישור היציאה נשארים שלבים נפרדים.',
          )}
        </p>
      </header>
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <button type="button" disabled={busy} className={shared.secondary} onClick={() => void reload().catch(report)}>
          {t('Reload records', 'טעינת רשומות מחדש')}
        </button>
        {pending && (
          <button type="button" disabled={busy} className={shared.secondary} onClick={() => void post(pending)}>
            {t('Retry the same save', 'ניסיון חוזר לאותה שמירה')}
          </button>
        )}
      </div>
      {state && (
        <>
          <p className={shared.hint}>
            {t(
              'New standard: Full-Day Fishing Trip; about six fishing hours and eight hours overall. Bait, rod use and transport included. First child $150, second same-household child $100. Further-child pricing is unconfigured. Keys retains its own terms. One active Sunday outing for this owner across both types.',
              'הטיול הרגיל החדש: יום דיג שלם, כשש שעות דיג וכשמונה שעות בסך הכול. כולל פיתיון, חכות לשימוש והסעה. 150 דולר לילד הראשון ו־100 דולר לילד השני מאותו משק בית. מחיר לילד נוסף טרם הוגדר. לקיז נשמרים תנאים נפרדים. לבעלים זה מתוכנן טיול פעיל אחד ביום ראשון, בשני הסוגים יחד.',
            )}
          </p>
          <DepartureEditor
            key={'departure-' + state.revision + '-' + (editingDepartureId ?? '')}
            initialId={editingDepartureId ?? ''}
            state={state}
            t={t}
            locale={locale}
            disabled={busy}
            command={command}
            onError={report}
          />
          <WeekEditor
            key={'week-' + state.revision}
            state={state}
            t={t}
            locale={locale}
            disabled={busy}
            command={command}
            onError={report}
          />
          <WeekOfferEditor
            key={'offer-' + state.revision}
            state={state}
            contacts={contacts}
            t={t}
            locale={locale}
            disabled={busy}
            command={command}
            onError={report}
          />
        </>
      )}
    </section>
  );
}

function DepartureEditor({
  initialId,
  state,
  t,
  locale,
  disabled,
  command,
  onError,
}: {
  initialId: string;
  state: TripState;
  t: Translate;
  locale: Locale;
  disabled: boolean;
  command: Command;
  onError: (value: unknown) => void;
}) {
  const [selectedId, select] = useState(initialId),
    selected = state.departures.find((row) => row.id === selectedId);
  return (
    <details className={styles.section} open>
      <summary>{t('Configure a real dated trip', 'הגדרת טיול בתאריך ממשי')}</summary>
      <Field label={t('Edit an existing departure', 'עריכת יציאה קיימת')}>
        <select value={selectedId} onChange={(event) => select(event.target.value)}>
          <option value="">{t('New departure', 'יציאה חדשה')}</option>
          {state.departures
            .filter((row) => row.status !== 'cancelled')
            .map((row) => (
              <option key={row.id} value={row.id}>
                {tripLocalFields(row.departureAt).date} · {row.title}
              </option>
            ))}
        </select>
      </Field>
      <DepartureFields
        key={selectedId || 'new'}
        selected={selected}
        state={state}
        t={t}
        locale={locale}
        disabled={disabled}
        command={command}
        onError={onError}
      />
      {selected && (
        <div className={styles.actions}>
          <button
            className={shared.secondary}
            disabled={disabled}
            type="button"
            onClick={() =>
              void command({ type: 'departure.publish', departureId: selected.id, published: !selected.published })
            }
          >
            {selected.published
              ? t('Remove from discovery', 'הסרה מגילוי טיולים')
              : t('Publish this option', 'פרסום אפשרות זו')}
          </button>
          <button
            className={shared.textButton}
            disabled={disabled}
            type="button"
            onClick={() => void command({ type: 'departure.archive', departureId: selected.id })}
          >
            {t('Archive empty draft', 'העברת טיוטה ריקה לארכיון')}
          </button>
        </div>
      )}
    </details>
  );
}
function DepartureFields({
  selected,
  state,
  t,
  locale,
  disabled,
  command,
  onError,
}: {
  selected?: TripDeparture | undefined;
  state: TripState;
  t: Translate;
  locale: Locale;
  disabled: boolean;
  command: Command;
  onError: (value: unknown) => void;
}) {
  const [meetingIds, setMeetingIds] = useState(selected?.meetingOptions?.map((row) => row.id) ?? []);
  const [ready, setReady] = useState(selected?.operationalReady ?? false);
  const held = Boolean(
    selected &&
      state.offers.some(
        (offer) => offer.departureId === selected.id && offer.children.some((child) => child.status !== 'cancelled'),
      ),
  );
  async function save(form: FormData) {
    const kind = get(form, 'kind') === 'keys' ? 'keys' : 'local',
      departureAt = instant(get(form, 'departureAt')),
      season = get(form, 'season');
    const previousGuests = [...(selected?.otherNonpayingChildren ?? [])];
    const otherNonpayingChildren = list(get(form, 'nonpaying')).map((name) => {
      const index = previousGuests.findIndex((child) => child.name === name);
      return index < 0 ? { id: crypto.randomUUID(), name } : previousGuests.splice(index, 1)[0]!;
    });
    await command({
      type: 'departure.save',
      ...(selected ? { departureId: selected.id } : {}),
      departure: {
        catalogueId: kind === 'local' ? STANDARD_CATALOGUE_ID : 'keys-v1',
        kind,
        title: get(form, 'title'),
        ...(season ? { season, configuredDate: tripLocalFields(departureAt).date } : {}),
        published: yes(form, 'published'),
        ...(get(form, 'venue') ? { venue: get(form, 'venue') } : {}),
        departureAt,
        returnAt: instant(get(form, 'returnAt')),
        fishingStartAt: instant(get(form, 'fishingStartAt')),
        fishingEndAt: instant(get(form, 'fishingEndAt')),
        desiredChildLimit: number(form, 'desiredChildLimit'),
        activityChildLimit: number(form, 'activityChildLimit'),
        sonAttending: yes(form, 'son'),
        otherNonpayingChildren,
        transport: {
          verified: yes(form, 'transportVerified'),
          totalSeats: number(form, 'seats'),
          driverAdults: number(form, 'drivers'),
          otherAdults: number(form, 'adults'),
          vehicleId: get(form, 'vehicle'),
        },
        ownerResourceId: selected?.ownerResourceId || 'Fishing owner',
        minimumPaid: number(form, 'minimum'),
        operationalReady: yes(form, 'ready'),
        pickupHub: {
          id: selected?.pickupHub.id ?? 'hub-' + crypto.randomUUID(),
          label: get(form, 'hubLabel'),
          permissionConfirmed: yes(form, 'hubPermission'),
        },
        meetingOptions: meetingIds.map((id) => ({
          id,
          label: get(form, id + '-label'),
          mode: get(form, id + '-mode'),
          meetAt: instant(get(form, id + '-meet')),
          collectAt: instant(get(form, id + '-collect')),
        })),
        mediaGroup: get(form, 'media'),
        equipment: get(form, 'equipment'),
        water: get(form, 'water'),
      },
    });
  }
  return (
    <SaveForm
      disabled={disabled || held}
      onSave={save}
      onError={onError}
      label={t('Save dated trip', 'שמירת הטיול המתוארך')}
    >
      {held && (
        <p className={shared.hint}>
          {t(
            'This departure has held or booked places. Frozen family offers are preserved; use the existing cancellation/review controls before replacing the trip.',
            'ליציאה זו יש מקומות שמורים או מוזמנים. ההצעות למשפחות נשמרות; יש להשתמש בבקרות הביטול והבדיקה הקיימות לפני החלפת הטיול.',
          )}
        </p>
      )}
      <div className={styles.grid}>
        <Field label={t('Trip name', 'שם הטיול')}>
          <input name="title" required maxLength={160} defaultValue={selected?.title} />
        </Field>
        <Field label={t('Format', 'סוג')}>
          <select name="kind" defaultValue={selected?.kind ?? 'local'}>
            <option value="local">{t('Full-Day Fishing Trip', 'טיול דיג ליום שלם')}</option>
            <option value="keys">{t('Keys Bridge — separate terms', 'גשרי הקיז — תנאים נפרדים')}</option>
          </select>
        </Field>
        <Field label={t('Season / configured weekday', 'עונה / יום פעילות מוגדר')}>
          <select name="season" defaultValue={selected?.season ?? ''}>
            <option value="">{t('Regular Sunday', 'יום ראשון רגיל')}</option>
            {(['midwinter', 'pesach', 'summer'] as const).map((season) => (
              <option key={season} value={season}>
                {tripSeasonLabel(season, locale)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className={shared.hint}>
        {t(
          'All times are America/New_York. The standard programme targets about six fishing hours and eight hours overall. Enter the real pickup, fishing and return times; small timetable shifts are allowed. Keys uses its actual separate itinerary. No date is generated automatically.',
          'כל השעות הן לפי ניו יורק. היעד לטיול הרגיל הוא כשש שעות דיג וכשמונה שעות בסך הכול. הזינו את זמני האיסוף, הדיג והחזרה בפועל; אפשר להתאים את לוח הזמנים. לקיז נקבע מסלול זמנים נפרד. לא נוצרים תאריכים אוטומטית.',
        )}
      </p>
      <div className={styles.grid}>
        {(
          [
            ['departureAt', t('Pickup / departure', 'איסוף / יציאה')],
            ['fishingStartAt', t('Fishing begins', 'תחילת הדיג')],
            ['fishingEndAt', t('Fishing ends', 'סיום הדיג')],
            ['returnAt', t('Return / collection', 'חזרה / איסוף בסיום')],
          ] as const
        ).map(([name, label]) => (
          <Field key={name} label={label}>
            <input type="datetime-local" name={name} required defaultValue={local(selected?.[name])} />
          </Field>
        ))}
      </div>
      <Field
        label={t('Actual fishing venue', 'מקום הדיג בפועל')}
        hint={t(
          'Enter the destination separately from pickup. It is required for ready, bookable current trips; an unfinished draft can leave it blank.',
          'יש להזין את היעד בנפרד מנקודת האיסוף. נדרש מקום לטיול עדכני שמוכן להזמנה; בטיוטה לא גמורה אפשר להשאיר ריק.',
        )}
      >
        <input name="venue" required={ready} maxLength={160} defaultValue={selected?.venue} />
      </Field>
      <Field label={t('Primary pickup point', 'נקודת האיסוף הראשית')}>
        <input name="hubLabel" required maxLength={160} defaultValue={selected?.pickupHub.label} />
      </Field>
      <Check name="hubPermission" checked={selected?.pickupHub.permissionConfirmed}>
        {t('Use of the actual primary hub is confirmed', 'השימוש בנקודת האיסוף הראשית אושר')}
      </Check>
      <fieldset className={styles.subsection}>
        <legend>
          {t('Additional transport or parent dropoff points', 'נקודות הסעה נוספות או הגעה עצמית עם ההורה')}
        </legend>
        <p className={shared.hint}>
          {t(
            'Each is an actual offered choice with explicit meet/collection times. Dropoff children still use activity places.',
            'כל נקודה היא אפשרות ממשית עם שעות מפגש ואיסוף מפורשות. גם ילדים שמגיעים עם ההורה נספרים במקומות הפעילות.',
          )}
        </p>
        {meetingIds.map((id) => {
          const meeting = selected?.meetingOptions?.find((row) => row.id === id);
          return (
            <div key={id} className={styles.meeting}>
              <div className={styles.grid}>
                <Field label={t('Point name', 'שם הנקודה')}>
                  <input name={id + '-label'} required maxLength={160} defaultValue={meeting?.label} />
                </Field>
                <Field label={t('Travel arrangement', 'אופן ההגעה')}>
                  <select name={id + '-mode'} defaultValue={meeting?.mode ?? 'transport'}>
                    <option value="transport">{t('Academy transport', 'הסעה מטעם האקדמיה')}</option>
                    <option value="dropoff">{t('Parent dropoff & collection', 'הגעה ואיסוף על ידי ההורה')}</option>
                  </select>
                </Field>
                <Field label={t('Meet at (New York)', 'מפגש (שעון ניו יורק)')}>
                  <input type="datetime-local" name={id + '-meet'} required defaultValue={local(meeting?.meetAt)} />
                </Field>
                <Field label={t('Collect at (New York)', 'איסוף בסיום (שעון ניו יורק)')}>
                  <input
                    type="datetime-local"
                    name={id + '-collect'}
                    required
                    defaultValue={local(meeting?.collectAt)}
                  />
                </Field>
              </div>
              <button
                className={shared.textButton}
                type="button"
                onClick={() => setMeetingIds((values) => values.filter((value) => value !== id))}
              >
                {t('Remove point', 'הסרת נקודה')}
              </button>
            </div>
          );
        })}
        <button
          className={shared.secondary}
          type="button"
          disabled={meetingIds.length >= 8}
          onClick={() => setMeetingIds((values) => [...values, 'point-' + crypto.randomUUID()])}
        >
          {t('Add actual meeting point', 'הוספת נקודת מפגש ממשית')}
        </button>
      </fieldset>
      <div className={styles.grid}>
        <Field label={t('Desired total boys', 'מספר הבנים הכולל הרצוי')}>
          <input
            name="desiredChildLimit"
            type="number"
            min={1}
            max={60}
            required
            defaultValue={selected?.desiredChildLimit ?? 10}
          />
        </Field>
        <Field label={t('Verified activity limit', 'מגבלת פעילות מאומתת')}>
          <input
            name="activityChildLimit"
            type="number"
            min={1}
            max={60}
            required
            defaultValue={selected?.activityChildLimit ?? 10}
          />
        </Field>
        <Field label={t('Minimum paid children for this departure', 'מינימום ילדים ששילמו ליציאה זו')}>
          <input name="minimum" type="number" min={1} max={60} required defaultValue={selected?.minimumPaid} />
        </Field>
      </div>
      <Check name="son" checked={selected?.sonAttending ?? true}>
        {t('Owner’s son attends and counts as a boy and vehicle occupant', 'בן הבעלים משתתף ונספר כילד וכנוסע ברכב')}
      </Check>
      <Field
        label={t(
          'Other nonpaying children — names separated by commas',
          'ילדים נוספים ללא תשלום — שמות מופרדים בפסיקים',
        )}
        hint={t(
          'They count toward activity and transport capacity. Existing names keep their participant records.',
          'הם נספרים בקיבולת הפעילות וההסעה. לשמות קיימים נשמרות רשומות המשתתפים.',
        )}
      >
        <input
          name="nonpaying"
          maxLength={2400}
          defaultValue={selected?.otherNonpayingChildren.map((child) => child.name).join(', ')}
        />
      </Field>
      <div className={styles.grid}>
        <Field label={t('Vehicle / transport reference', 'מזהה הרכב / ההסעה')}>
          <input name="vehicle" required maxLength={160} defaultValue={selected?.transport.vehicleId} />
        </Field>
        <Field label={t('Actual total vehicle seats', 'מספר המושבים הכולל ברכב בפועל')}>
          <input
            name="seats"
            type="number"
            min={0}
            max={80}
            required
            defaultValue={selected?.transport.totalSeats ?? 0}
          />
        </Field>
        <Field label={t('Driver adults', 'מבוגרים שנוהגים')}>
          <input
            name="drivers"
            type="number"
            min={0}
            max={8}
            required
            defaultValue={selected?.transport.driverAdults ?? 1}
          />
        </Field>
        <Field label={t('Other adults', 'מבוגרים נוספים')}>
          <input
            name="adults"
            type="number"
            min={0}
            max={15}
            required
            defaultValue={selected?.transport.otherAdults ?? 0}
          />
        </Field>
      </div>
      <Check name="transportVerified" checked={selected?.transport.verified}>
        {t('The actual vehicle, seats and permitted use are verified', 'הרכב, המושבים והשימוש המותר אומתו')}
      </Check>
      <div className={styles.grid}>
        <Field label={t('Media cohort', 'קבוצת מדיה')}>
          <select name="media" defaultValue={selected?.mediaGroup ?? 'no'}>
            <option value="no">{t('No video-capable devices', 'ללא מכשירים המאפשרים וידאו')}</option>
            <option value="yes">{t('Uses media', 'משתמשים במדיה')}</option>
          </select>
        </Field>
        <Field label={t('Actual equipment / bait arrangements', 'סידורי ציוד ופיתיון בפועל')}>
          <textarea
            name="equipment"
            maxLength={1000}
            defaultValue={selected?.equipment ?? t('Bait and rods for use included', 'כולל פיתיון וחכות לשימוש')}
          />
        </Field>
        <Field label={t('Actual water arrangements', 'סידורי מים בפועל')}>
          <textarea name="water" maxLength={1000} defaultValue={selected?.water} />
        </Field>
      </div>
      <label className={shared.check}>
        <input type="checkbox" name="ready" checked={ready} onChange={(event) => setReady(event.target.checked)} />
        <span>{t('Actual operational arrangements are ready', 'הסידורים התפעוליים בפועל מוכנים')}</span>
      </label>
      <Check name="published" checked={selected?.published}>
        {t('Publish this actual option for eligible families', 'פרסום האפשרות הממשית למשפחות המתאימות')}
      </Check>
    </SaveForm>
  );
}

function WeekEditor({
  state,
  t,
  locale,
  disabled,
  command,
  onError,
}: {
  state: TripState;
  t: Translate;
  locale: Locale;
  disabled: boolean;
  command: Command;
  onError: (value: unknown) => void;
}) {
  const [id, select] = useState(''),
    selected = state.weeks?.find((row) => row.id === id);
  return (
    <details className={styles.section}>
      <summary>{t('Configure an explicit four- or five-day week', 'הגדרת שבוע מפורש של ארבעה או חמישה ימים')}</summary>
      <Field label={t('Week configuration', 'הגדרת השבוע')}>
        <select value={id} onChange={(event) => select(event.target.value)}>
          <option value="">{t('New week', 'שבוע חדש')}</option>
          {state.weeks?.map((week) => (
            <option key={week.id} value={week.id}>
              {week.startDate} · {week.title}
            </option>
          ))}
        </select>
      </Field>
      <WeekFields
        key={id || 'new'}
        state={state}
        selected={selected}
        t={t}
        locale={locale}
        disabled={disabled}
        command={command}
        onError={onError}
      />
    </details>
  );
}
function WeekFields({
  state,
  selected,
  t,
  locale,
  disabled,
  command,
  onError,
}: {
  state: TripState;
  selected?: NonNullable<TripState['weeks']>[number] | undefined;
  t: Translate;
  locale: Locale;
  disabled: boolean;
  command: Command;
  onError: (value: unknown) => void;
}) {
  const [ids, setIds] = useState(selected?.departureIds ?? []),
    [priced, setPriced] = useState(Boolean(selected?.prices));
  async function save(form: FormData) {
    if (priced && !yes(form, 'creditTerms')) throw Error('INVALID_PRICE');
    await command({
      type: 'week.save',
      ...(selected ? { weekId: selected.id } : {}),
      week: {
        title: get(form, 'weekTitle'),
        startDate: get(form, 'startDate'),
        componentCount: number(form, 'count'),
        departureIds: ids,
        published: yes(form, 'publishWeek'),
        prices: priced
          ? ids.map((departureId) => ({
              departureId,
              firstMinor: tripMoneyToMinor(get(form, departureId + '-first')),
              secondMinor: tripMoneyToMinor(get(form, departureId + '-second')),
            }))
          : null,
        terms: priced
          ? {
              cancellationBasis: 'actual_component_paid_value',
              creditTermsAcknowledged: true,
              note: get(form, 'termsNote'),
            }
          : null,
      },
    });
  }
  return (
    <SaveForm
      disabled={disabled}
      onSave={save}
      onError={onError}
      label={t('Save week configuration', 'שמירת הגדרת השבוע')}
    >
      <div className={styles.grid}>
        <Field label={t('Week title', 'כותרת השבוע')}>
          <input name="weekTitle" required maxLength={160} defaultValue={selected?.title} />
        </Field>
        <Field label={t('Week begins', 'תחילת השבוע')}>
          <input name="startDate" type="date" required defaultValue={selected?.startDate} />
        </Field>
        <Field label={t('Actual component count', 'מספר ימי הפעילות בפועל')}>
          <select name="count" defaultValue={selected?.componentCount ?? 4}>
            <option value="4">{t('Four actual trips', 'ארבעה טיולים ממשיים')}</option>
            <option value="5">{t('Five actual trips', 'חמישה טיולים ממשיים')}</option>
          </select>
        </Field>
      </div>
      <p className={shared.hint}>
        {t(
          'Select actual published summer departures within the same seven-day week. An incomplete or unpriced week cannot be purchased. No package price or automatic discount is assumed.',
          'בחרו יציאות קיץ ממשיות ומפורסמות בתוך אותו שבוע של שבעה ימים. אי אפשר לרכוש שבוע לא שלם או ללא מחיר. לא מניחים מחיר חבילה או הנחה אוטומטית.',
        )}
      </p>
      <fieldset className={styles.subsection}>
        <legend>{t('Actual component trips', 'הטיולים המרכיבים את השבוע')}</legend>
        {state.departures
          .filter((row) => row.season === 'summer' && row.published && row.status !== 'cancelled')
          .map((row) => (
            <label className={shared.check} key={row.id}>
              <input
                type="checkbox"
                checked={ids.includes(row.id)}
                onChange={(event) =>
                  setIds((values) =>
                    event.target.checked ? [...values, row.id] : values.filter((id) => id !== row.id),
                  )
                }
              />
              <span>
                {tripLocalFields(row.departureAt).date} · {tripFormatLabel(row, locale)} · {row.pickupHub.label}
              </span>
            </label>
          ))}
      </fieldset>
      <label className={shared.check}>
        <input type="checkbox" checked={priced} onChange={(event) => setPriced(event.target.checked)} />
        <span>
          {t(
            'Configure this week’s actual per-day monetary allocation and terms',
            'הגדרת ההקצאה הכספית הממשית לכל יום והתנאים לשבוע זה',
          )}
        </span>
      </label>
      {priced && (
        <>
          <p className={shared.hint}>
            {t(
              'Enter independent package allocations. They replace the ordinary fares for this week; do not stack another sibling/weekly discount. Third-child pricing is unavailable.',
              'הזינו הקצאות עצמאיות לחבילה. הן מחליפות את המחירים הרגילים לשבוע זה; אין לצרף עוד הנחת אחים או שבוע. מחיר לילד שלישי אינו זמין.',
            )}
          </p>
          {ids.map((id) => {
            const departure = state.departures.find((row) => row.id === id),
              price = selected?.prices?.find((row) => row.departureId === id);
            return (
              <fieldset key={id} className={styles.subsection}>
                <legend>
                  {departure ? tripLocalFields(departure.departureAt).date + ' · ' + departure.title : id}
                </legend>
                <div className={styles.grid}>
                  <Field label={t('First child — USD for this day', 'ילד ראשון — דולרים ליום זה')}>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      name={id + '-first'}
                      defaultValue={price ? (price.firstMinor / 100).toFixed(2) : ''}
                    />
                  </Field>
                  <Field
                    label={t(
                      'Second same-household child — USD for this day',
                      'ילד שני מאותו משק בית — דולרים ליום זה',
                    )}
                  >
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      name={id + '-second'}
                      defaultValue={price ? (price.secondMinor / 100).toFixed(2) : ''}
                    />
                  </Field>
                </div>
              </fieldset>
            );
          })}
          <Field label={t('Explicit package note shown to the family', 'הערת חבילה מפורשת שתוצג למשפחה')}>
            <textarea name="termsNote" maxLength={2000} defaultValue={selected?.terms?.note} />
          </Field>
          <Check name="creditTerms" checked={selected?.terms?.creditTermsAcknowledged} required>
            {t(
              'Existing 24-hour cancellation rules use the actual paid per-day allocation, never an undiscounted list price; credit cannot be issued twice.',
              'כללי הביטול הקיימים של 24 שעות משתמשים בהקצאה ששולמה בפועל לכל יום, ולא במחיר מחירון ללא הנחה; אין להעניק זיכוי כפול.',
            )}
          </Check>
        </>
      )}
      <Check name="publishWeek" checked={selected?.published}>
        {t('Publish this configured week for eligible families', 'פרסום השבוע המוגדר למשפחות המתאימות')}
      </Check>
    </SaveForm>
  );
}

function WeekOfferEditor({
  state,
  contacts,
  t,
  locale,
  disabled,
  command,
  onError,
}: {
  state: TripState;
  contacts: TripOwnerContact[];
  t: Translate;
  locale: Locale;
  disabled: boolean;
  command: Command;
  onError: (value: unknown) => void;
}) {
  const [weekId, setWeek] = useState(''),
    [householdId, setFamily] = useState('');
  const week = state.weeks?.find((row) => row.id === weekId),
    family = state.households.find((row) => row.id === householdId);
  const children =
    family?.children.filter(
      (child) =>
        isCurrentTripChildEligible(child) &&
        week?.departureIds.every(
          (id) => state.departures.find((row) => row.id === id)?.mediaGroup === (child.mediaUse ? 'yes' : 'no'),
        ),
    ) ?? [];
  async function save(form: FormData) {
    const childIds = form.getAll('child').map(String);
    if (!week || childIds.length < 1 || childIds.length > 2) throw Error('INVALID_REQUEST');
    await command({
      type: 'week.offer.prepare',
      weekId,
      householdId,
      childIds,
      ownerNote: '',
      meetingIds: Object.fromEntries(week.departureIds.map((id) => [id, get(form, id + '-meeting')])),
    });
  }
  return (
    <details className={styles.section}>
      <summary>{t('Prepare one complete week offer for a family', 'הכנת הצעה לשבוע שלם למשפחה')}</summary>
      <p className={shared.hint}>
        {t(
          'Every day is checked and reserved together. One itemized purchase covers the complete week. The parent must review and accept every dated component before payment.',
          'כל הימים נבדקים ונשמרים יחד. רכישה מפורטת אחת מכסה את השבוע השלם. ההורה צריך לעיין ולקבל את כל רכיבי השבוע המתוארכים לפני תשלום.',
        )}
      </p>
      <SaveForm
        disabled={disabled}
        onSave={save}
        onError={onError}
        label={t('Prepare complete week offer', 'הכנת הצעה לשבוע שלם')}
      >
        <div className={styles.grid}>
          <Field label={t('Priced, published week', 'שבוע מתומחר ומפורסם')}>
            <select required value={weekId} onChange={(event) => setWeek(event.target.value)}>
              <option value="">{t('Choose actual week', 'בחירת שבוע ממשי')}</option>
              {state.weeks
                ?.filter((row) => isTripWeekPriced(state, row))
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.startDate} · {row.title}
                  </option>
                ))}
            </select>
          </Field>
          <Field label={t('Verified Fishing household', 'משק בית מאומת באקדמיה לדיג')}>
            <select required value={householdId} onChange={(event) => setFamily(event.target.value)}>
              <option value="">{t('Choose family', 'בחירת משפחה')}</option>
              {state.households
                .filter((row) => contacts.some((contact) => contact.householdId === row.id && contact.eligibleParent))
                .map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.profile.guardianName}
                  </option>
                ))}
            </select>
          </Field>
        </div>
        <fieldset className={styles.subsection}>
          <legend>{t('Eligible actual children (one or two)', 'ילדים מתאימים בפועל (אחד או שניים)')}</legend>
          {children.map((child) => (
            <Check key={child.id} name="child" value={child.id}>
              {child.name} · {child.age}
            </Check>
          ))}
          {family && !children.length && (
            <p>
              {t('No saved child is eligible for every day in this week.', 'אין ילד שמור שמתאים לכל ימי השבוע הזה.')}
            </p>
          )}
        </fieldset>
        {week?.departureIds.map((id) => {
          const departure = state.departures.find((row) => row.id === id);
          return (
            departure && (
              <Field
                key={id}
                label={tripLocalFields(departure.departureAt).date + ' · ' + tripFormatLabel(departure, locale)}
              >
                <select name={id + '-meeting'} required>
                  {departureMeetings(departure).map((point) => (
                    <option key={point.id} value={point.id}>
                      {point.label} ·{' '}
                      {point.mode === 'dropoff' ? t('Parent dropoff', 'הגעה עם ההורה') : t('Transport', 'הסעה')} ·{' '}
                      {tripLocalFields(point.meetAt).time}
                    </option>
                  ))}
                </select>
              </Field>
            )
          );
        })}
      </SaveForm>
    </details>
  );
}
export default IndividualTripsOwnerCatalogue;
