import { cookies } from 'next/headers';
import { notFound,redirect } from 'next/navigation';
import { isLocale } from '../../../../lib/locale.ts';
import { SESSION_COOKIE } from '../../../../lib/security/session.ts';
import { individualTripsRuntime } from '../../../../features/individual-trips/runtime.ts';
import { TripRecognitionPanel } from '../../../../features/fishing-recognition/panel.tsx';
import { IndividualTripsWorkspace } from '../../../../features/individual-trips/workspace.tsx';
import { FishingSmsInbox } from '../../../../features/fishing-sms/owner-inbox.tsx';
import { FishingSmsStore } from '../../../../features/fishing-sms/store.ts';
import { fishingSmsOwnerEnabled } from '../../../../features/fishing-sms/config.ts';
import { SundayKeysInterestService } from '../../../../features/individual-trips/interest-service.ts';
import { SundayKeysOwnerQueue } from '../../../../features/individual-trips/interest-owner-queue.tsx';
import { sundayKeysInquiryEnabled } from '../../../../features/individual-trips/sunday-keys-release.ts';
export const dynamic='force-dynamic';
export const metadata={title:'Fishing Academy — trip workspace',robots:{index:false,follow:false,nocache:true}};
export default async function Page({params,searchParams}:{params:Promise<{locale:string}>;searchParams?:Promise<{smsPage?:string|string[];keysPage?:string|string[];keysArea?:string|string[]}>}){
 const {locale}=await params;if(!isLocale(locale))notFound();
 const runtime=await individualTripsRuntime().catch(()=>null);if(!runtime)notFound();
 const token=(await cookies()).get(SESSION_COOKIE)?.value;
 if(!token)redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/trips/owner`)}`);
 const actor=await runtime.identity.services.sessions.actor(token).catch(()=>null);
 if(!actor)redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/trips/owner`)}`);
 if(actor.id!==runtime.config.ownerAccountId||actor.role!=='practitioner')notFound();
 try{await runtime.trips.read(actor);}catch{notFound();}
 const query=await searchParams;
 const smsPage=query?.smsPage;
 const smsAvailable=fishingSmsOwnerEnabled();
 const smsInbox=smsAvailable ? <FishingSmsInbox store={new FishingSmsStore(runtime.trips)} actor={actor} locale={locale} cursor={typeof smsPage==='string'?smsPage:undefined}/> : null;
 const queueEnabled=sundayKeysInquiryEnabled() || process.env.LS_FISHING_SUNDAY_KEYS_OWNER_ENABLED==='true';
 const interestQueue=queueEnabled ? <SundayKeysOwnerQueue
   service={new SundayKeysInterestService(runtime.identity.store,runtime.identity.config,runtime.identity.clock)}
   actor={actor} config={runtime.config} locale={locale} cursor={typeof query?.keysPage==='string'?query.keysPage:undefined}
   area={typeof query?.keysArea==='string'?query.keysArea:undefined}/> : null;
 return <IndividualTripsWorkspace locale={locale} mode="owner" seasonalOwnerPanel smsInbox={smsInbox} interestQueue={interestQueue} recognition={<TripRecognitionPanel locale={locale} mode="owner"/>}/>;
}
