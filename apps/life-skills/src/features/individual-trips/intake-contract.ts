import { z } from 'zod';
import { isCurrentTripChildEligible, tripChildSchema, tripProfileSchema } from './contract.ts';

export const INDIVIDUAL_TRIP_INTAKE_VERSION = 'fishing-trip-intake-v1' as const;
export const INDIVIDUAL_TRIP_INTAKE_MAX_BYTES = 16_384;
const label = z.string().trim().min(1).max(160);
const note = z.string().trim().max(2000).default('');
const option = z.object({ date: z.string().regex(/^20\d{2}-\d{2}-\d{2}$/), kind: z.enum(['local', 'keys']), pickupAreas: z.array(label).max(8).refine(values => new Set(values).size === values.length) }).strict();

/** An untrusted saved form, never a household grant or a booking command. */
export const individualTripIntakeSchema = z.object({
  profile: tripProfileSchema.refine(profile => profile.contactConsent),
  children: z.array(tripChildSchema.extend({ clientId: z.uuid() }).strict()).min(1).max(15),
  availability: z.array(z.object({ childClientId: z.uuid(), selection: z.enum(['all', 'any']), options: z.array(option).min(1).max(30), note }).strict()).max(30),
}).strict().superRefine((value, context) => {
  if (new Set(value.children.map(child => child.clientId)).size !== value.children.length) context.addIssue({ code: 'custom', message: 'Duplicate child reference' });
  for (const request of value.availability) {
    const child = value.children.find(row => row.clientId === request.childClientId);
    if (!child || !isCurrentTripChildEligible(child)) context.addIssue({ code: 'custom', message: 'Ineligible request child' });
    // Same calendar and duplicate-option rules as availability.save. There is
    // deliberately no future-date gate: delayed activation cannot lose a form.
    if (request.options.some(row => {
      const date = new Date(row.date + 'T12:00:00Z');
      return !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== row.date || date.getUTCDay() !== 0;
    })) context.addIssue({ code: 'custom', message: 'Invalid Sunday date' });
    if (new Set(request.options.map(row => row.date + ':' + row.kind)).size !== request.options.length) context.addIssue({ code: 'custom', message: 'Duplicate date option' });
  }
});
export type IndividualTripIntake = z.infer<typeof individualTripIntakeSchema>;
export const individualTripIntakeClaimSchema = z.object({
  operationId: z.uuid(), expectedRevision: z.number().int().min(0), adultConfirmed: z.literal(true),
  childMapping: z.record(z.uuid(), z.uuid().nullable()),
}).strict();
export type IndividualTripClaim = z.infer<typeof individualTripIntakeClaimSchema>;
