'use client';
import {useId,useState} from 'react';
import {sessionInfo} from '../identity/client.ts';
import styles from '../individual-trips/workspace.module.css';
import smsStyles from './sms.module.css';

type Props = {
  locale:'en'|'he'; contacts:{id:string;name:string|null;phone:string}[];
  cursor?:string|undefined; accountEmail:string|null;
};

export function FishingSmsPhoneLabel({locale,contacts,cursor,accountEmail}:Props) {
  const he=locale==='he', id=useId();
  const [selection,setSelection]=useState(''), [busy,setBusy]=useState(false), [notice,setNotice]=useState('');
  const selected=contacts.find(c=>c.id===selection)?.id;
  const t=(en:string,hebrew:string)=>he?hebrew:en;

  async function apply(action:'label'|'export') {
    if(busy || (action==='label'&&!selected)) return;
    setBusy(true);setNotice('');
    try {
      const session=await sessionInfo();
      const res=await fetch('/api/individual-trips/sms-contacts',{
        method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
        headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrfToken},
        body:JSON.stringify({action,...(cursor?{cursor}:{}),...(selected?{contactId:selected}:{})}),
      });
      if(!res.ok) {
        if(res.status===409) {setNotice(t('This inquiry is no longer eligible. Refresh the page.','הפנייה כבר אינה מתאימה. רעננו את העמוד.'));return;}
        throw new Error();
      }
      if(action==='export') {
        if(!res.headers.get('content-type')?.startsWith('text/csv')) throw new Error();
        const href=URL.createObjectURL(await res.blob()), a=document.createElement('a');
        a.href=href;a.download='fishing-sms-contacts.csv';document.body.append(a);a.click();a.remove();
        window.setTimeout(()=>URL.revokeObjectURL(href),1000);
        setNotice(t('CSV download started. Import it into the Google Contacts account used on your phone.','הורדת קובץ ה־CSV החלה. ייבאו אותו לחשבון אנשי הקשר של Google שבטלפון שלכם.'));
        return;
      }
      const result=await res.json();
      switch(result?.data?.status) {
        case 'labeled': setNotice(t('Label verified in Google Contacts.','התווית אומתה באנשי הקשר של Google.'));break;
        case 'already_labeled': setNotice(t('This contact already has the label.','התווית כבר מופיעה אצל איש הקשר הזה.'));break;
        case 'ambiguous': setNotice(t('More than one saved contact has this number. Review them in your address book.','המספר מופיע אצל כמה אנשי קשר. בדקו אותם ברשימת אנשי הקשר.'));break;
        case 'absence_unverified': setNotice(t('No exact match was returned. Check the number in your address book.','לא נמצאה התאמה מדויקת. בדקו את המספר ברשימת אנשי הקשר.'));break;
        default: throw new Error();
      }
    } catch {
      setNotice(action==='export'
        ? t('The download failed. Refresh the inquiry list and try again.','ההורדה נכשלה. רעננו את רשימת הפניות ונסו שוב.')
        : t('Could not verify the label. Check your contact list before trying again.','לא ניתן לאמת את התווית. בדקו את אנשי הקשר לפני ניסיון נוסף.'));
    }
    finally {setBusy(false);}
  }

  if(!contacts.length) return null;
  return <section className={styles.stack+' '+smsStyles.phoneLabel} aria-labelledby={id}>
    <h3 id={id}>{t('SMS contacts on your phone','אנשי קשר בטלפון שמעדיפים SMS')}</h3>
    <p>{t('The private label ','התווית הפרטית ')}<bdi dir="ltr">Fishing Academy – SMS</bdi>{t(' records a texting preference. Check the inquiry before following up. Marketing requires separate permission.',
      ' מציינת העדפה להודעות טקסט. לפני מענה בדקו את מצב הפנייה. לשיווק נדרשת הסכמה נפרדת.')}</p>
    <label className={styles.field}>{t('Eligible SMS contacts','אנשי קשר שמעדיפים SMS')}
      <select value={selected||''} disabled={busy} onChange={e=>{setSelection(e.target.value);setNotice('');}}>
        <option value="">{t('All on this page','כל הרשומות בעמוד')}</option>
        {contacts.map(c=><option key={c.id} value={c.id}>{c.name ? c.name+' · ' : ''}{c.phone}</option>)}
      </select>
    </label>
    <p>{t('Google creates contacts when you import a CSV. Choose only the contacts you want to add.',
      'ייבוא קובץ CSV יוצר אנשי קשר ב־Google. בחרו רק את מי שברצונכם להוסיף.')}</p>
    <div className={styles.actions}>
      <button type="button" className={styles.secondary} disabled={busy} onClick={()=>void apply('export')}>{t('Download Google Contacts CSV','הורדת CSV לאנשי הקשר של Google')}</button>
      {accountEmail&&<button type="button" className={styles.secondary} disabled={busy||!selected} onClick={()=>void apply('label')}>{t('Label selected existing contact','הוספת תווית לאיש הקשר שנבחר')}</button>}
    </div>
    {accountEmail&&<p className={styles.hint}>{t('For direct labeling, choose one contact saved in ','להוספת תווית ישירות בחרו איש קשר אחד השמור בחשבון ')}<bdi>{accountEmail}</bdi>.</p>}
    <p role="status">{notice}</p>
  </section>;
}
