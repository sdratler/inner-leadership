import { z } from 'zod';

export const fishingSmsPhone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const providerId = z.string().min(1).max(256).refine(value => !/[\u0000-\u001f\u007f]/.test(value));
export const fishingSmsInbound = z.object({
  eventId: providerId, accountId: providerId, chatId: providerId,
  phone: fishingSmsPhone, text: z.string().max(4096), occurredAt: z.iso.datetime({offset: true}),
}).strict();
export type FishingSmsInbound = z.infer<typeof fishingSmsInbound>;
export const fishingSmsBinding = fishingSmsInbound.pick({accountId:true, chatId:true, phone:true});
export type FishingSmsBinding = z.infer<typeof fishingSmsBinding>;

export const fishingSmsProgress = z.object({
  phase: z.enum(['adult','name','area','dates','complete','declined','manual']),
  adultConfirmed: z.boolean(), name: z.string().nullable(), area: z.string().nullable(), dates: z.string().nullable(),
  stopped: z.boolean(), resumeRequired: z.boolean(), needsOwner: z.boolean().default(false),
}).strict();
export type FishingSmsProgress = z.infer<typeof fishingSmsProgress>;
export type FishingSmsLead = Omit<FishingSmsProgress,'resumeRequired'> & {
  id: string; phone: string; canReply: boolean; createdAt: string; updatedAt: string;
};
export const FISHING_SMS_VERSION = 'individual-fishing-sms-v1';
export const FISHING_SMS_PAGE = 50;
