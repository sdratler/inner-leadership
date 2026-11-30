'use client';
import { Check, Field, SaveForm, get, yes, type Translate } from './family-fields.tsx';
import type { TripOffer } from './contract.ts';

/** An exception belongs to an actual component booking, independently of the payment anchor. */
export function OwnerCancellationException({
  offer,
  t,
  disabled,
  onError,
  onResolve,
}: {
  offer: Pick<TripOffer, 'id' | 'children'>;
  t: Translate;
  disabled: boolean;
  onError: (error: unknown) => void;
  onResolve: (input: { offerId: string; childIds: string[]; grantCredit: boolean; note: string }) => Promise<void>;
}) {
  const children = offer.children.filter(
    (child) =>
      child.status === 'reconciliation_required' ||
      (child.cancellationReason === 'owner' && child.cancellationFinalizedAt === null),
  );
  if (!children.length) return null;
  return (
    <SaveForm
      disabled={disabled}
      onError={onError}
      label={t('Resolve cancellation exception', 'הכרעה בחריג ביטול')}
      onSave={(form) =>
        onResolve({
          offerId: offer.id,
          childIds: form.getAll('exceptionChild').map(String),
          grantCredit: yes(form, 'grantCredit'),
          note: get(form, 'exceptionNote'),
        })
      }
    >
      {children.map((child) => (
        <Check name="exceptionChild" value={child.childId} key={child.childId}>
          {child.childName}
        </Check>
      ))}
      <Check name="grantCredit">
        {t('Restore eligible allocated value as credit', 'החזרת סכום משויך מתאים כזיכוי')}
      </Check>
      <Field label={t('Decision and reason', 'החלטה ונימוק')}>
        <textarea name="exceptionNote" required maxLength={2000} />
      </Field>
    </SaveForm>
  );
}
