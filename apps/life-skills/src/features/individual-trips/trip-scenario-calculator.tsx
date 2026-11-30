'use client';
import { useState } from 'react';
import { calculateOutingScenario } from './trip-scenario.ts';
import styles from './workspace.module.css';

export function TripScenarioCalculator({ locale }: { locale: 'en' | 'he' }) {
  const t = (en: string, he: string) => (locale === 'he' ? he : en);
  const [numbers, setNumbers] = useState({
    first: '',
    second: '0',
    nonpaying: '1',
    payments: '',
    fixed: '350',
    perChild: '15',
    percent: '3.30',
    perPayment: '0.30',
  });
  const format = new Intl.NumberFormat(locale === 'he' ? 'he-IL' : 'en-US', { style: 'currency', currency: 'USD' });
  const fields = [
    ['first', 'Households with a first child', 'משפחות עם ילד ראשון', false],
    ['second', 'Second children', 'ילדים שניים מאותה משפחה', false],
    ['nonpaying', 'Children attending without a fare', 'ילדים נוספים ללא תשלום', false],
    ['fixed', 'Outing expenses ($)', 'הוצאות קבועות לטיול ($)', true],
    ['perChild', 'Expense per attending child ($)', 'הוצאה לכל ילד משתתף ($)', true],
    ['percent', 'Estimated card fee (%)', 'עמלת כרטיס משוערת (%)', true],
    ['perPayment', 'Fixed fee per transaction ($)', 'עמלה קבועה לעסקה ($)', true],
    ['payments', 'Number of transactions', 'מספר עסקאות', false],
  ] as const;
  const valid = fields.every(
    ([key, , , decimal]) =>
      (key === 'payments' && !numbers.payments) || (decimal ? /^\d+(\.\d{1,2})?$/ : /^\d+$/).test(numbers[key]),
  );
  const cents = (value: string) => Math.round(Number(value) * 100);
  const result = valid
    ? calculateOutingScenario({
        firstChildren: Number(numbers.first),
        secondChildren: Number(numbers.second),
        nonpayingChildren: Number(numbers.nonpaying),
        transactions: Number(numbers.payments || numbers.first),
        fixedCostMinor: cents(numbers.fixed),
        costPerChildMinor: cents(numbers.perChild),
        feeBasisPoints: cents(numbers.percent),
        feePerTransactionMinor: cents(numbers.perPayment),
      })
    : null;
  return (
    <details className={styles.card}>
      <summary>
        <strong>{t('Estimate one standard outing', 'תחזית לטיול רגיל אחד')}</strong>
      </summary>
      <p>
        {t(
          'Enter the family mix and your expected costs. The starting cost assumptions are illustrative. The standard fares are $150 for a first child and $100 for a second child in the same family.',
          'הזינו את הרכב המשפחות ואת ההוצאות הצפויות. ההוצאות המוצגות בתחילה הן להמחשה. המחיר הרגיל הוא 150 דולר לילד הראשון ו־100 דולר לילד השני מאותה משפחה.',
        )}
      </p>
      <div className={styles.formFields}>
        {fields.map(([key, en, he, decimal]) => (
          <label key={key}>
            {t(en, he)}
            <input
              type="text"
              dir="ltr"
              inputMode={decimal ? 'decimal' : 'numeric'}
              maxLength={10}
              value={numbers[key]}
              placeholder={key === 'payments' ? numbers.first : undefined}
              onChange={(event) => setNumbers({ ...numbers, [key]: event.target.value })}
            />
          </label>
        ))}
      </div>
      <p className={styles.hint}>
        {t(
          'The estimate assumes card payment and one transaction per family unless you enter another count.',
          'התחזית מניחה תשלום בכרטיס ועסקה אחת למשפחה, אלא אם הוזן מספר אחר.',
        )}
      </p>
      <div aria-live="polite">
        {result ? (
          <dl className={styles.facts}>
            {[
              [t('Gross fares', 'הכנסות מכרטיסים'), result.grossMinor],
              [t('Estimated processing fees', 'עמלות סליקה משוערות'), result.feeMinor],
              [t('Estimated expenses including fees', 'הוצאות משוערות כולל עמלות'), result.expensesMinor],
              [
                t('Remaining before owner pay and other overhead', 'יתרה לפני שכר המפעיל והוצאות נוספות'),
                result.contributionMinor,
              ],
            ].map(([label, amount]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <bdi>{format.format(Number(amount) / 100)}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>
            {numbers.first
              ? t(
                  'Check the amounts and family counts. The pier limit is ten children including nonpaying participants.',
                  'בדקו את הסכומים ואת מספר המשפחות. ניתן לתכנן עד עשרה ילדים במזח כולל ילדים ללא תשלום.',
                )
              : t('Enter a number of families to see the estimate.', 'הזינו את מספר המשפחות להצגת התחזית.')}
          </p>
        )}
      </div>
    </details>
  );
}
