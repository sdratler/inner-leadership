import { notFound } from "next/navigation";
import { isLocale } from "../../../lib/locale.ts";
import { LoginClient } from "../../../features/identity/login-client.tsx";

export const dynamic = "force-dynamic";
export async function generateMetadata({params, searchParams}: {
  params: Promise<{locale:string}>; searchParams: Promise<{next?:string | string[]}>;
}) {
  const {locale} = await params, {next} = await searchParams;
  const fishing = next === `/${locale}/trips` || next === `/${locale}/trips/owner`;
  return {title: fishing ? (locale === 'he' ? 'כניסה לאקדמיה לדיג' : 'Fishing Academy — Sign in') : 'Life Skills — Sign in',
    robots: {index:false,follow:false}};
}

export default async function LoginPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <LoginClient locale={locale} />;
}
