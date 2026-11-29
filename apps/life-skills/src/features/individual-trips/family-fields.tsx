import type { FormEvent, ReactNode } from 'react';
import type { TripChild } from './contract.ts';
import styles from './workspace.module.css';

export type Translate = (en: string, he: string) => string;
export const get = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
export const yes = (form: FormData, name: string) => form.get(name) === 'on';
export const list = (value: string) => [...new Set(value.split(/[,\n]/).map(item => item.trim()).filter(Boolean))];

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className={styles.field}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Check({ name, children, value, checked, required = false }: { name: string; children: ReactNode; value?: string; checked?: boolean | undefined; required?: boolean }) {
  return <label className={styles.check}><input type="checkbox" name={name} value={value} defaultChecked={checked} required={required} /><span>{children}</span></label>;
}
export function SaveForm({ children, disabled, onSave, onError, label }: { children: ReactNode; disabled: boolean; onSave: (data: FormData) => void | Promise<void>; onError: (error: unknown) => void; label: string }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    void Promise.resolve().then(() => onSave(data)).catch(onError);
  }
  return <form onSubmit={submit}><fieldset disabled={disabled} className={styles.formFields}>{children}<button className={styles.primary} type="submit">{label}</button></fieldset></form>;
}

export function readChild(form:FormData, prefix=''): Omit<TripChild,'id'> {
  return {name:get(form,prefix+'childName'), age:Number(get(form,prefix+'age')),
    mediaUse:get(form,prefix+'mediaUse')==='yes', ownsRod:yes(form,prefix+'ownsRod'),
    fishingExperience:get(form,prefix+'experience')};
}

export function ChildFields({t,child,prefix='',onAgeChange}: {
  t:Translate; child?:TripChild | undefined; prefix?:string; onAgeChange?:(age:number)=>void;
}) {
  return <>
    <div className={styles.grid}><Field label={t('Child’s name', 'שם הילד')}><input name={prefix+'childName'} required maxLength={160} defaultValue={child?.name} /></Field><Field label={t('Age', 'גיל')}><input name={prefix+'age'} onChange={event=>onAgeChange?.(Number(event.target.value))} type="number" required min="1" max="17" defaultValue={child?.age} /></Field></div>
    <Field label={t('Media habits', 'הרגלי שימוש במדיה')}><select name={prefix+'mediaUse'} required defaultValue={child ? child.mediaUse ? 'yes' : 'no' : ''}><option value="" disabled>{t('Choose', 'בחירה')}</option><option value="no">{t('Does not use media', 'אינו משתמש במדיה')}</option><option value="yes">{t('Uses media', 'משתמש במדיה')}</option></select></Field>
    <p className={styles.hint}>{t('The media-no group excludes smartphones, tablets and all video-capable devices, including filtered or offline devices. Non-video gaming devices require the instructor’s permission. Media-yes does not create an additional screen ban.', 'בקבוצת ללא מדיה אין טלפונים חכמים, טאבלטים או כל מכשיר שמאפשר וידאו, גם מסונן או ללא אינטרנט. מכשירי משחק ללא וידאו מותרים רק באישור המדריך. קבוצת משתמשי מדיה אינה מוסיפה איסור מסכים.')}</p>
    <Field label={t('Fishing experience & useful notes', 'ניסיון בדיג והערות מועילות')}><textarea name={prefix+'experience'} maxLength={2000} defaultValue={child?.fishingExperience} /></Field><Check name={prefix+'ownsRod'} checked={child?.ownsRod}>{t('This child has a fishing rod', 'לילד יש חכת דיג')}</Check>
  </>;
}
