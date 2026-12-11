import { notFound } from 'next/navigation';
import { isLocale } from '../../../../../lib/locale.ts';
import { SundayInterestReturn } from '../../../../../features/individual-trips/interest-return-client.tsx';
import { sundayKeysInquiryEnabled } from '../../../../../features/individual-trips/sunday-keys-release.ts';

export const dynamic = 'force-dynamic';
export const metadata = {robots:{index:false,follow:false,nocache:true},referrer:'no-referrer' as const};
export default async function Page({params}:{params:Promise<{locale:string}>}) {
  const {locale} = await params;
  if (!isLocale(locale) || !sundayKeysInquiryEnabled()) notFound();
  return <SundayInterestReturn locale={locale}/>;
}
