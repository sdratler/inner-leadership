import { notFound } from 'next/navigation';
import { isLocale } from '../../../../../lib/locale.ts';
import { sundayKeysInquiryEnabled } from '../../../../../features/individual-trips/sunday-keys-release.ts';
import { sundayInquiryCopy } from '../../../../../features/individual-trips/sunday-inquiry-copy.ts';
import { SundayInquiryPage } from '../../../../../features/individual-trips/sunday-inquiry-page.tsx';

export const dynamic = 'force-dynamic';
type PageProps = {params: Promise<{locale: string}>};

async function campaignLocale({params}: PageProps) {
  const {locale} = await params;
  if (!isLocale(locale) || !sundayKeysInquiryEnabled()) notFound();
  return locale;
}

export async function generateMetadata(props: PageProps) {
  const locale = await campaignLocale(props);
  return {title: sundayInquiryCopy[locale].title, description: sundayInquiryCopy[locale].noDates,
    robots: {index: false, follow: false, nocache: true}};
}

export default async function Page(props: PageProps) {
  return <SundayInquiryPage locale={await campaignLocale(props)}/>;
}
