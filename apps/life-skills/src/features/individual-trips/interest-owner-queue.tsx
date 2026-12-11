import type { Actor } from '../identity/types.ts';
import type { TripRuntimeConfig } from './config.ts';
import type { SundayKeysInterestService } from './interest-service.ts';
import { sundayPickupLabels } from './sunday-inquiry-copy.ts';
import styles from './workspace.module.css';

type Props = {
  service: SundayKeysInterestService; actor: Actor; config: TripRuntimeConfig; locale: 'en' | 'he';
  cursor?: string | undefined; area?: string | undefined;
};

export async function SundayKeysOwnerQueue({ service, actor, config, locale, cursor, area }: Props) {
  const he = locale === 'he';
  const selected = area && Object.hasOwn(sundayPickupLabels, area) ? area as keyof typeof sundayPickupLabels : undefined;
  const page = await service.listOwner(actor, config, cursor, selected).catch(() => null);
  const route = '/' + locale + '/trips/owner';
  const anchor = '#sunday-keys-inquiries';
  const pageHref = (next?: string) => {
    const params = new URLSearchParams();
    if (selected) params.set('keysArea', selected);
    if (next) params.set('keysPage', next);
    return route + (params.size ? '?' + params.toString() : '') + anchor;
  };
  const date = new Intl.DateTimeFormat(he ? 'he-IL' : 'en-US', { timeZone: 'America/New_York', dateStyle: 'medium' });
  return <section className={styles.card} id="sunday-keys-inquiries">
    <h2>{he ? 'בקשות לטיולי יום ראשון בקיז' : 'Sunday Keys inquiries'}</h2>
    <form className={styles.inquiryFilter} action={route + anchor} method="get">
      <label>{he ? 'אזור איסוף מועדף' : 'Preferred pickup area'}
        <select name="keysArea" defaultValue={selected ?? ''}>
          <option value="">{he ? 'כל האזורים' : 'All areas'}</option>
          {Object.entries(sundayPickupLabels).map(([value, label]) => <option key={value} value={value}>{label[locale]}</option>)}
        </select>
      </label><button className={styles.secondary} type="submit">{he ? 'סינון' : 'Filter'}</button>
    </form>
    {!page ? <p>{he ? 'לא ניתן לטעון את הבקשות כרגע.' : 'The inquiries could not be loaded.'}</p>
      : page.inquiries.length ? <ul>{page.inquiries.map(inquiry => <li key={inquiry.id}>
        <p><time dateTime={inquiry.receivedAt}>{date.format(new Date(inquiry.receivedAt))}</time>{' · '}
          {inquiry.verified === 0 ? (he ? 'ממתין לאימות' : 'Awaiting verification')
            : (he ? `${inquiry.verified} מתוך ${inquiry.requests} בקשות אומתו` : `${inquiry.verified} of ${inquiry.requests} requests verified`)}</p>
        <bdi className={styles.inquiryEmail}>{inquiry.email}</bdi>
        {inquiry.pickupArea && <p>{sundayPickupLabels[inquiry.pickupArea][locale]}</p>}
      </li>)}</ul> : <p>{he ? 'אין בקשות להצגה.' : 'No inquiries to show.'}</p>}
    {cursor && <a href={pageHref()}>{he ? 'לבקשות העדכניות' : 'Latest inquiries'}</a>}
    {page?.nextCursor && <a href={pageHref(page.nextCursor)}>{he ? 'לבקשות נוספות' : 'More inquiries'}</a>}
  </section>;
}
