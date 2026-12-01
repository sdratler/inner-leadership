import { notFound } from 'next/navigation';
import { isLocale } from '../../../lib/locale.ts';
import { individualTripsRuntime } from '../../../features/individual-trips/runtime.ts';
import { TripRecognitionPanel } from '../../../features/fishing-recognition/panel.tsx';
import { IndividualTripsWorkspace } from '../../../features/individual-trips/workspace.tsx';
import { publishedFishingSmsNumber } from '../../../features/fishing-sms/config.ts';
export const dynamic='force-dynamic';
export async function generateMetadata({params}: {params: Promise<{locale: string}>}) {
  const {locale} = await params;
  return {
    title: locale === 'he' ? 'האקדמיה לדיג — המשפחה שלכם' : 'Fishing Academy — your family',
    robots: {index: false, follow: false, nocache: true},
  };
}
export default async function Page({params}:{params:Promise<{locale:string}>}){
 const {locale}=await params;if(!isLocale(locale))notFound();
 try{await individualTripsRuntime();}catch{notFound();}
  return <IndividualTripsWorkspace locale={locale} mode="parent" smsNumber={publishedFishingSmsNumber()} recognition={<TripRecognitionPanel locale={locale} mode="parent"/>}/>;
}
