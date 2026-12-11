import { cookies } from "next/headers";
import { notFound,redirect } from "next/navigation";
import { isLocale } from "../../../lib/locale.ts";
import { LoginClient } from "../../../features/identity/login-client.tsx";
import {fishingOwnerWorkspace,fishingOwnerEntryDestination} from '../../../features/integration/fishing-owner-routing.ts';

import {SESSION_COOKIE} from '../../../lib/security/session.ts';
import {AppError} from '../../../lib/errors.ts';
import {individualTripsRuntime} from '../../../features/individual-trips/runtime.ts';
import {loginReturnDestination} from '../../../features/identity/login-return.ts';

const hasFishingEntry = () => process.env.LS_INDIVIDUAL_TRIPS_ENABLED==='true' && process.env.LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED==='true';
export const dynamic = "force-dynamic";
export async function generateMetadata({params, searchParams}: {
  params: Promise<{locale:string}>; searchParams: Promise<{next?:string | string[]}>;
}) {
  const {locale} = await params, {next} = await searchParams;
  const fishing = (next===undefined && hasFishingEntry()) || next === `/${locale}/trips` ||
    next === `/${locale}/trips/owner` || next === `/${locale}/trips/keys/return`;
  return {title: fishing ? (locale === 'he' ? 'כניסה לאקדמיה לדיג' : 'Fishing Academy — Sign in') : 'Life Skills — Sign in',
    robots: {index:false,follow:false}};
}

export default async function LoginPage({ params,searchParams }: { params: Promise<{ locale: string }>;searchParams?:Promise<{next?:string|string[];mode?:string|string[]}> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const query=await searchParams;
  if((query?.mode===undefined||query.mode==='login')&&await fishingOwnerWorkspace()){
    const destination=fishingOwnerEntryDestination(locale,typeof query?.next==='string'?query.next:null);
    if(destination)redirect(destination);
  }
  const genericFishingEntry=query?.next===undefined && hasFishingEntry();
  if(genericFishingEntry && query?.mode==='continue'){
    const token=(await cookies()).get(SESSION_COOKIE)?.value;
    if(token){
      const runtime=await individualTripsRuntime();
      const actor=await runtime.identity.services.sessions.actor(token).catch((error:unknown)=>{
        if(error instanceof AppError && error.code==='UNAUTHENTICATED')return null;
        throw error;
      });
      if(actor){
        if(actor.role==='parent' && await runtime.trips.hasFishingFamilyEntry(actor))redirect(`/${locale}/trips`);
        const destination=loginReturnDestination(locale,actor.role,null);
        if(destination)redirect(destination);
      }
    }
  }
  return <LoginClient locale={locale} genericFishingEntry={genericFishingEntry}/>;
}
