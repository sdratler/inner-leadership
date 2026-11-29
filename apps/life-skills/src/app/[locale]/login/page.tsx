import { notFound,redirect } from "next/navigation";
import { isLocale } from "../../../lib/locale.ts";
import { LoginClient } from "../../../features/identity/login-client.tsx";
import {fishingOwnerWorkspace,fishingOwnerEntryDestination} from '../../../features/integration/fishing-owner-routing.ts';

export const dynamic = "force-dynamic";
export async function generateMetadata({params, searchParams}: {
  params: Promise<{locale:string}>; searchParams: Promise<{next?:string | string[]}>;
}) {
  const {locale} = await params, {next} = await searchParams;
  const fishing = next === `/${locale}/trips` || next === `/${locale}/trips/owner`;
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
  return <LoginClient locale={locale} />;
}
