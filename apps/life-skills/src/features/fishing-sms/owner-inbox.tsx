import {z} from 'zod';
import {FishingSmsPhoneLabel} from './phone-label.tsx';
import {fishingSmsContactGroupOwner} from './phone-label-server.ts';
import type {FishingSmsStore} from './store.ts';
import type {Actor} from '../identity/types.ts';
import styles from './sms.module.css';
import workspace from '../individual-trips/workspace.module.css';

type Props = {store: FishingSmsStore; actor: Actor; locale: 'en' | 'he'; cursor?: string | undefined};

export async function FishingSmsInbox({store, actor, locale, cursor}: Props) {
  const he = locale === 'he';
  const pageCursor = z.uuid().safeParse(cursor).data;
  const page = await store.list(actor, pageCursor).catch(() => null);
  if (!page) return <section className={workspace.card} id="sms-inquiries">
    <h2>{he ? 'פניות בהודעות טקסט' : 'Text-message inquiries'}</h2>
    <p>{he ? 'לא ניתן לטעון כרגע את הפניות בהודעות טקסט.' : 'Text-message inquiries are temporarily unavailable.'}</p>
  </section>;
  const base = '/' + locale + '/trips/owner';
  return <section className={workspace.card + ' ' + styles.smsInbox} id="sms-inquiries">
    <h2>{he ? 'פניות בהודעות טקסט' : 'Text-message inquiries'}</h2>
    {page.leads.length ? <ul className={styles.smsRows}>{page.leads.map(lead=><li key={lead.id}>
      <strong>{lead.name || (he ? 'פנייה חדשה' : 'New inquiry')}</strong>{' · '}<bdi>{lead.phone}</bdi>
      <p>{lead.stopped ? (he ? 'ביקשו להפסיק הודעות' : 'Text messages stopped') :
          lead.needsOwner ? (he ? 'ביקשו מענה אישי בהודעת טקסט' : 'Personal reply requested by text') :
          lead.canReply ? (he ? 'בקשת המידע נשמרה' : 'Interest saved') :
          lead.phase === 'declined' ? (he ? 'הפנייה נסגרה ללא אישור הורה' : 'Closed without adult confirmation') :
          lead.phase === 'complete' ? (he ? 'נדרש חידוש הפנייה בהודעה' : 'Waiting for a new text opt-in') :
          lead.phase === 'manual' ? (he ? 'ממתינים למענה אישי' : 'Waiting for a personal reply') :
          (he ? 'ההרשמה בהודעת טקסט החלה' : 'Text signup started')}</p>
      {lead.area && <p>{he ? 'אזור' : 'Area'} · {lead.area}</p>}
      {lead.dates && <p>{he ? 'תאריכים אפשריים' : 'Possible dates'} · {lead.dates}</p>}
    </li>)}</ul> : <p>{he ? 'עדיין אין פניות בהודעות טקסט בעמוד זה.' : 'No text-message inquiries on this page yet.'}</p>}
    {pageCursor && <a href={base+'#sms-inquiries'}>{he ? 'לפניות האחרונות' : 'Latest inquiries'}</a>}
    {page.nextCursor && <p><a href={base+'?smsPage='+encodeURIComponent(page.nextCursor)+'#sms-inquiries'}>{he ? 'פניות נוספות' : 'More inquiries'}</a></p>}
    <FishingSmsPhoneLabel locale={locale} contacts={page.leads.filter(lead=>lead.canReply).map(({id,name,phone})=>({id,name,phone}))} cursor={pageCursor} accountEmail={fishingSmsContactGroupOwner(process.env)}/>
  </section>;
}
