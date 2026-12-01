'use client';

import {useState} from 'react';
import {isCurrentTripChildEligible, type TripHousehold, type TripOption} from './contract.ts';
import {upcomingSundayDates} from './config.ts';
import type {IndividualTripIntake, IndividualTripClaim} from './intake-contract.ts';
import {Check, ChildFields, Field, SaveForm, get, list, readChild, yes, type Translate} from './family-fields.tsx';
import styles from './workspace.module.css';
import {FishingSmsOption} from '../fishing-sms/public-option.tsx';

type FormProps = {t:Translate; disabled:boolean; onError:(error:unknown)=>void};
type ChildRow = {id:string; age:number; dates:string[]};
export type PendingIntakes = {revision:number; drafts:{operationId:string;intake:IndividualTripIntake}[]};

export function TripIntakeForm({t,locale,disabled,onError,onSubmit,smsNumber}:FormProps & {
  locale:'en'|'he'; smsNumber?:string | undefined; onSubmit:(email:string,intake:IndividualTripIntake)=>Promise<void>;
}) {
  const emptyChild = ():ChildRow=>({id:crypto.randomUUID(),age:0,dates:[]});
  const [children,setChildren] = useState<ChildRow[]>(()=>[emptyChild()]);
  const [minimum] = useState(()=>upcomingSundayDates(new Date(),1)[0]);
  function updateChild(id:string,change:(child:ChildRow)=>ChildRow) {
    setChildren(rows=>rows.map(row=>row.id===id?change(row):row));
  }
  async function save(form:FormData) {
    const pickupAreas=list(get(form,'pickupAreas'));
    const intake:IndividualTripIntake={
      profile:{guardianName:get(form,'guardianName'),phone:get(form,'phone'),pickupAreas,
        contactConsent:yes(form,'contactConsent'),marketingConsent:yes(form,'marketingConsent')},
      children:children.map(child=>({clientId:child.id,...readChild(form,child.id+'-')})),
      availability:children.filter(child=>isCurrentTripChildEligible(child)&&child.dates.length>0).map(child=>({
        childClientId:child.id,selection:get(form,child.id+'-selection')==='all'?'all':'any',
        options:child.dates.map((id):TripOption=>({date:get(form,id+'-date'),kind:get(form,id+'-kind')==='keys'?'keys':'local',pickupAreas})),
        note:'',
      })),
    };
    await onSubmit(get(form,'email'),intake);
  }
  return <section id="family-registration" className={styles.card}>
    {smsNumber && <FishingSmsOption phone={smsNumber} locale={locale}/>}
    <SaveForm disabled={disabled} onError={onError} label={t('Save registration and email me a link','שמירת ההרשמה וקבלת קישור בדוא״ל')} onSave={save}>
      <p className={styles.hint}>{t('Full-Day Fishing Trip: about six fishing hours and eight hours overall, with bait, rod use and transportation. $150 for the first child and $100 for the second child from the same household on that trip. Registration and date requests are free; you review an actual offer before purchase.', 'טיול דיג ליום שלם: כשש שעות דיג וכשמונה שעות בסך הכול, כולל פיתיון, חכות לשימוש והסעה. 150 דולר לילד הראשון ו־100 דולר לילד השני מאותו משק בית באותו טיול. ההרשמה ובקשות התאריכים בחינם; לפני רכישה תוצג הצעה ממשית.')}</p>
      <h2>{t('Parent or guardian','פרטי ההורה או האפוטרופוס')}</h2>
      <div className={styles.grid}>
        <Field label={t('Your full name','שם מלא')}><input name="guardianName" autoComplete="name" maxLength={120} required/></Field>
        <Field label={t('Your email','כתובת דוא״ל')} hint={t('Your private account link goes here.','לכתובת זו יישלח הקישור לחשבון הפרטי.')}><input name="email" type="email" dir="ltr" autoComplete="email" maxLength={254} required/></Field>
        <Field label={t('Phone (optional)','טלפון (רשות)')}><input name="phone" dir="ltr" type="tel" autoComplete="tel" maxLength={40}/></Field>
        <Field label={t('Preferred pickup areas (optional)','אזורי איסוף מועדפים (רשות)')} hint={t('For more than one area, separate the names with commas.','אפשר להזין כמה אזורים ולהפריד ביניהם בפסיקים.')}><input name="pickupAreas" maxLength={500}/></Field>
      </div>
      <div className={styles.intakeHeading}><h2>{t('Children and possible dates','ילדים ותאריכים אפשריים')}</h2>
        <p>{t('Sunday fishing trips are for boys ages ','טיולי הדיג בימי ראשון מיועדים לבנים בגילי ')}<bdi dir="ltr">9–17</bdi>{t('. You can also add siblings to your family profile.','. אפשר להוסיף גם אחים לפרופיל המשפחה.')}</p></div>
      {children.map((child,index)=><fieldset key={child.id} className={styles.intakeChild}>
        <legend>{t('Child','ילד')} {index+1}</legend>
        <ChildFields t={t} prefix={child.id+'-'} onAgeChange={age=>updateChild(child.id,row=>({...row,age}))}/>
        {isCurrentTripChildEligible(child)&&<div className={styles.intakeDates}>
          <h3>{t('Preferred Sundays (optional)','ימי ראשון מועדפים (רשות)')}</h3>
          {child.dates.map((id,i)=><div key={id} className={styles.option}>
            <div className={styles.grid}>
              <Field label={t('Sunday date','יום ראשון')+' '+(i+1)}><input name={id+'-date'} type="date" min={minimum} step={7} required/></Field>
              <Field label={t('Outing','סוג טיול')}><select name={id+'-kind'}><option value="local">{t('Full-Day Fishing Trip','טיול דיג ליום שלם')}</option><option value="keys">{t('Florida Keys','פלורידה קיז')}</option></select></Field>
            </div>
            <button className={styles.textButton} type="button" onClick={()=>updateChild(child.id,row=>({...row,dates:row.dates.filter(date=>date!==id)}))}>{t('Remove date','הסרת תאריך')}</button>
          </div>)}
          {child.dates.length>1&&<Field label={t('Which dates would you like?','אילו תאריכים מתאימים לכם?')}><select name={child.id+'-selection'}><option value="any">{t('Any one of these dates','אחד מהתאריכים האלה')}</option><option value="all">{t('Every selected date','כל התאריכים שנבחרו')}</option></select></Field>}
          <button className={styles.secondary} type="button" disabled={child.dates.length>=30} onClick={()=>updateChild(child.id,row=>({...row,dates:[...row.dates,crypto.randomUUID()]}))}>{t('Add a possible Sunday','הוספת יום ראשון אפשרי')}</button>
        </div>}
        {children.length>1&&<button className={styles.textButton} type="button" onClick={()=>setChildren(rows=>rows.filter(row=>row.id!==child.id))}>{t('Remove this child from this form','הסרת הילד מהטופס הזה')}</button>}
      </fieldset>)}
      <button className={styles.secondary} type="button" disabled={children.length>=15} onClick={()=>setChildren(rows=>[...rows,emptyChild()])}>{t('Add another child','הוספת ילד נוסף')}</button>
      <Check name="adultConfirmed" required>{t('I am an adult parent or guardian registering my family.','אני הורה או אפוטרופוס בגיר/ה ורושם/ת את משפחתי.')}</Check>
      <Check name="contactConsent" required>{t('Fishing Academy may contact me about my account and trip requests.','האקדמיה לדיג רשאית ליצור איתי קשר בנוגע לחשבון ולבקשות הטיול שלי.')}</Check>
      <Check name="marketingConsent">{t('I would also like to receive program news (optional).','אשמח לקבל גם חדשות ועדכונים על התוכנית (רשות).')}</Check>
      <div className={styles.intakeLinks}><a href={`/${locale}/florida#privacy`} target="_blank" rel="noreferrer">{t('Privacy','פרטיות')}</a>
        <a href={`/${locale}/florida#terms`} target="_blank" rel="noreferrer">{t('Participation information','מידע על ההשתתפות')}</a></div>
    </SaveForm>
  </section>;
}

export function ReviewIntakes({pending,household,t,disabled,onError,onClaim,onDismiss,onRefresh}:FormProps & {
  pending:PendingIntakes; household:TripHousehold|undefined; onClaim:(input:IndividualTripClaim)=>Promise<void>; onDismiss:(id:string)=>Promise<void>; onRefresh:()=>Promise<void>;
}) {
  return <section className={styles.card}><h2>{t('Review your saved registration','בדיקת פרטי ההרשמה שנשמרו')}</h2>
    <p>{t('Confirm a form you recognize to add its details to your Fishing household. You can dismiss an unfamiliar form.','אשרו טופס שמילאתם כדי להוסיף את פרטיו למשק הבית שלכם. אפשר להתעלם מטופס שאינכם מזהים.')}</p>
    {household && <p>{t('Your household keeps its current contact preferences. For each child below, choose a different existing profile for their dates or add them as a new child.','העדפות הקשר השמורות במשק הבית יישארו בתוקף. לכל ילד בחרו פרופיל קיים שונה לשיוך התאריכים, או הוסיפו ילד חדש.')}</p>}
    {pending.drafts.map(({operationId,intake})=><SaveForm key={operationId} disabled={disabled} onError={onError} label={t('Confirm my family registration','אישור ההרשמה המשפחתית')} onSave={form=>onClaim({
      operationId, expectedRevision:pending.revision, adultConfirmed:true,
      childMapping:Object.fromEntries(intake.children.map(child=>[child.clientId,get(form,child.clientId)==='new'?null:(get(form,child.clientId)||null)])),
    })}>
      <div><h3>{intake.profile.guardianName}</h3><p>{[intake.profile.phone,...intake.profile.pickupAreas].filter(Boolean).join(' · ')}</p>
        {!household && <p>{intake.profile.marketingConsent?t('Account and trip messages, plus program news','הודעות על החשבון והטיולים, כולל עדכוני התוכנית'):t('Account and trip messages only','הודעות על החשבון והטיולים בלבד')}</p>}</div>
      {intake.children.map(child=><div key={child.clientId} className={styles.option}>
        <strong>{child.name} · {t('Age','גיל')} {child.age}</strong>
        <p>{child.mediaUse?t('Uses media','משתמש במדיה'):t('No video devices','ללא מכשירי וידאו')} · {child.ownsRod?t('Has a rod','יש חכה'):t('Needs a rod','נדרשת חכה')}</p>
        {child.fishingExperience&&<p>{child.fishingExperience}</p>}
        {intake.availability.filter(r=>r.childClientId===child.clientId).map((r,i)=><div key={i}><p>{r.selection==='all'?t('Every selected date','כל התאריכים שנבחרו'):t('Any one date','אחד מהתאריכים')} · {r.options.map(o=>[o.date,o.kind==='keys'?t('Florida Keys','פלורידה קיז'):t('Local fishing','דיג מקומי'),...o.pickupAreas].join(' · ')).join(' / ')}</p>{r.note&&<p>{r.note}</p>}</div>)}
        {household && <Field label={t('Add to my household as','שיוך למשק הבית שלי')}><select name={child.clientId} required defaultValue="">
          <option value="" disabled>{t('Choose a profile','בחירת פרופיל')}</option><option value="new">{t('A new child','ילד חדש')}</option>
          {household.children.filter(c=>!intake.availability.some(r=>r.childClientId===child.clientId)||isCurrentTripChildEligible(c)).map(c=><option value={c.id} key={c.id}>{c.name} · {c.age}</option>)}
        </select></Field>}
      </div>)}
      <button type="button" className={styles.textButton} onClick={()=>void onDismiss(operationId).catch(onError)}>{t('Dismiss this form','התעלמות מהטופס הזה')}</button>
    </SaveForm>)}
    <button type="button" className={styles.textButton} disabled={disabled} onClick={()=>void onRefresh().catch(onError)}>{t('Refresh saved registration','רענון פרטי ההרשמה')}</button>
  </section>;
}
