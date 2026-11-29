import { notFound, redirect } from 'next/navigation';
import { CalendarWorkspace } from '../../../../features/calendar/workspace.tsx';
import { calendarPageSession } from '../../../../features/calendar/page-session.ts';
import { calendarView, civilDate, shiftDay } from '../../../../features/calendar/time.ts';
import { isLocale } from '../../../../lib/locale.ts';
import { text } from '../../../../features/calendar/copy.ts';
import { AppError } from '../../../../lib/errors.ts';
import { loginHref, practitionerReturnPath } from '../../../../features/identity/login-return.ts';
import {calendarMode,type CalendarMode} from '../../../../features/calendar/mode.ts';
import {fishingOwnerWorkspace,fishingOwnerEntryDestination} from '../../../../features/integration/fishing-owner-routing.ts';
import '../../../../ui/workspace/workspace.css';
export const dynamic='force-dynamic';
export const revalidate=0;
export const metadata={robots:{index:false,follow:false}};
type Props={params:Promise<{locale:string}>;searchParams:Promise<Record<string,string|string[]|undefined>>};
export default async function Page({params,searchParams}:Props){
 const {locale}=await params;if(!isLocale(locale))notFound();
 const query=await searchParams,returnPath=practitionerReturnPath(locale,'calendar',query);
 const fishingOwner=await fishingOwnerWorkspace();
 const destination=fishingOwner?fishingOwnerEntryDestination(locale,returnPath):null;
 if(destination)redirect(destination);
 try{await calendarPageSession('practitioner');}catch(error){
  if(error instanceof AppError&&error.code==='UNAUTHENTICATED')redirect(loginHref(locale,returnPath));
  if(error instanceof AppError&&(error.code==='FORBIDDEN'||error.code==='NOT_FOUND'))notFound();
  return <main lang={locale} dir={locale==='he'?'rtl':'ltr'} className="ls-cal"><h1>{text(locale).title}</h1><p role="alert">{text(locale).unavailable}</p><a href={returnPath}>{text(locale).retry}</a></main>;
 }
 let date=civilDate(new Date().toISOString());
 try{if(typeof query.date==='string')date=shiftDay(query.date,0);}catch{notFound();}
 const view=calendarView(query.view);
 let mode:CalendarMode;try{mode=calendarMode(query.mode);}catch{notFound();}
 const caseId=typeof query.caseId==='string'&&/^[0-9a-f-]{36}$/i.test(query.caseId)?query.caseId:'';
 return <CalendarWorkspace key={mode} locale={locale} role="practitioner" initialDate={date} initialView={view} initialCaseId={caseId} initialTaskId={new URL(returnPath,'https://life-skills.invalid').searchParams.get('taskId')??''} initialMode={mode} allowDemo={!fishingOwner} selectedClientContext={query.context==='client'&&Boolean(caseId)}/>;
}
