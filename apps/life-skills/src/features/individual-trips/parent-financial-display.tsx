import type { TripOffer } from './contract.ts';
import styles from './workspace.module.css';

export function ParentPurchaseBalance({
  accepted,
  weekly = false,
  amount,
  locale,
}: {
  accepted: boolean;
  weekly?: boolean;
  amount: string;
  locale: 'en' | 'he';
}) {
  const t = (en: string, he: string) => (locale === 'he' ? he : en);
  const label = accepted
    ? weekly
      ? t('Whole-week balance due', 'יתרה לתשלום לכל השבוע')
      : t('Balance due', 'יתרה לתשלום')
    : weekly
      ? t('Quoted week · acceptance needed', 'הצעת מחיר לשבוע · נדרשת קבלה')
      : t('Quoted balance · acceptance needed', 'יתרה בהצעת המחיר · נדרשת קבלה');
  return (
    <div className={styles.summaryLine}>
      <span>{label}</span>
      <strong>
        <bdi>{amount}</bdi>
      </strong>
    </div>
  );
}
export function ParentInvoiceMismatchNotice({
  invoice,
  dueMinor,
  locale,
}: {
  invoice: TripOffer['invoice'];
  dueMinor: number;
  locale: 'en' | 'he';
}) {
  if (invoice?.status !== 'open' || dueMinor === (invoice.verifiedRemainingMinor ?? invoice.amountMinor)) return null;
  return (
    <p className={styles.hint}>
      {locale === 'he'
        ? 'היתרה בחשבון השתנתה. אנא המתינו לחשבונית מעודכנת לפני תשלום דרך קישור שכבר נשלח בדוא״ל.'
        : 'Your account balance has changed. Please wait for an updated invoice before paying through an earlier email link.'}
    </p>
  );
}
