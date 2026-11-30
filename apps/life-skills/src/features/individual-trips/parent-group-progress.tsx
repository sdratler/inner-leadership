import type { TripGroupSummary } from './contract.ts';
import styles from './parent-dashboard.module.css';

/** Display readiness and interest separately: planning targets are not verified capacity. */
export function ParentGroupProgress({
  group,
  locale,
  compact = false,
}: {
  group: TripGroupSummary;
  locale: 'en' | 'he';
  compact?: boolean;
}) {
  const t = (en: string, he: string) => (locale === 'he' ? he : en);
  const pending = t('Capacity and paid minimum pending verification', 'הקיבולת והמינימום בתשלום ממתינים לאימות');
  if (compact)
    return (
      <small>
        {group.interestedChildren} {t('interested', 'מתעניינים')} ·{' '}
        {group.capacityVerified ? (
          <>
            {group.paidPlaces}/{group.minimumPaid} {t('paid', 'שולמו')} ·{' '}
            {group.status === 'confirmed'
              ? t('departure confirmed', 'היציאה מאושרת')
              : group.placesNeeded > 0
                ? t(`${group.placesNeeded} more needed`, `נדרשים עוד ${group.placesNeeded}`)
                : t('minimum reached · awaiting final confirmation', 'הושג המינימום · ממתינים לאישור סופי')}
          </>
        ) : (
          pending
        )}
      </small>
    );
  return (
    <dl className={styles.groupNumbers}>
      <div>
        <dt>{t('Interested children', 'ילדים מתעניינים')}</dt>
        <dd data-metric="interest">{group.interestedChildren}</dd>
      </div>
      {group.capacityVerified ? (
        <>
          <div>
            <dt>{t('Paid / minimum', 'שולמו / מינימום')}</dt>
            <dd data-metric="paid">
              {group.paidPlaces}/{group.minimumPaid} · {group.placesNeeded} {t('more needed', 'נדרשים עוד')}
            </dd>
          </div>
          <div>
            <dt>{t('Remaining places', 'מקומות שנותרו')}</dt>
            <dd data-metric="capacity">
              {group.remainingActivityPlaces} {t('activity', 'לפעילות')} · {group.remainingTransportPlaces}{' '}
              {t('transport', 'בהסעה')}
            </dd>
          </div>
        </>
      ) : (
        <div>
          <dt>{t('Group readiness', 'מוכנות הקבוצה')}</dt>
          <dd>{pending}</dd>
        </div>
      )}
    </dl>
  );
}
