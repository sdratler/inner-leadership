import { notFound, redirect } from "next/navigation";
import { isLocale } from "@/lib/locale.ts";
import {fishingOwnerWorkspace} from '@/features/integration/fishing-owner-routing.ts';
export default async function PractitionerHome({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  if(await fishingOwnerWorkspace())redirect(`/${locale}/trips/owner`);
  redirect(`/${locale}/app/calendar`);
}
