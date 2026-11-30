import { z } from "zod";

export const RECOGNITION_VERSION = "fishing-recognition-v1" as const;
export const RECOGNITION_PERMISSION_VERSION =
  "fishing-recognition-sharing-v1" as const;
export const RECOGNITION_API = "/api/individual-trips/recognition";
const id = z.uuid(),
  text = z.string().trim().min(1).max(600);
const pair = z
  .object({ en: text, he: z.string().trim().max(600).default("") })
  .strict();
const base = {
  operationId: id,
  expectedRevision: z.number().int().nonnegative(),
};
export const recognitionInput = z
  .object({
    householdId: id,
    childId: id,
    departureId: id.optional(),
    observedOn: z.string().regex(/^20\d{2}-\d{2}-\d{2}$/),
    displayName: z.string().trim().min(1).max(80),
    category: pair,
    criteria: text,
    observation: pair,
  })
  .strict();
export const recognitionCommand = z.discriminatedUnion("type", [
  z
    .object({
      ...base,
      type: z.literal("draft"),
      recordId: id.optional(),
      input: recognitionInput,
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("issue"),
      recordId: id,
      observedPersonally: z.literal(true),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("correct"),
      recordId: id,
      input: recognitionInput,
      reason: text,
    })
    .strict(),
  z
    .object({ ...base, type: z.literal("revoke"), recordId: id, reason: text })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("publish"),
      recordId: id,
      audience: z.enum(["family", "cohort", "public"]),
      includePhoto: z.boolean(),
      confirmedAudience: z.literal(true),
    })
    .strict(),
  z
    .object({
      ...base,
      type: z.literal("permission"),
      recordId: id,
      contentVersion: z.number().int().positive(),
      audience: z.enum(["cohort", "public"]),
      granted: z.boolean(),
      displayName: z.string().trim().min(1).max(80),
      allowPhoto: z.boolean(),
      version: z.literal(RECOGNITION_PERMISSION_VERSION),
      confirmed: z.literal(true),
    })
    .strict(),
]);
export const recognitionUpload = z
  .object({
    ...base,
    recordId: id,
    bytes: z.string().min(1).max(1_398_104),
    source: z.string().trim().min(8).max(400),
    caption: pair,
    onlyThisChild: z.literal(true),
    rightsConfirmed: z.literal(true),
  })
  .strict();
export type RecognitionCommand = z.infer<typeof recognitionCommand>;
export type RecognitionInput = z.infer<typeof recognitionInput>;
export type RecognitionUpload = z.infer<typeof recognitionUpload>;
export type RecognitionAudience = "family" | "cohort" | "public";
export type RecognitionPermission = {
  version: typeof RECOGNITION_PERMISSION_VERSION;
  contentVersion: number;
  digest: string;
  accountId: string;
  audience: "cohort" | "public";
  granted: boolean;
  displayName: string;
  allowPhoto: boolean;
  at: string;
};
export type RecognitionPhoto = {
  id: string;
  sha256: string;
  width: number;
  height: number;
  bytes: number;
  caption: { en: string; he: string };
  sourceHash: string;
  source: string;
};
export type RecognitionRecord = RecognitionInput & {
  version: typeof RECOGNITION_VERSION;
  id: string;
  revision: number;
  contentVersion: number;
  issuerId: string;
  status: "draft" | "issued" | "corrected" | "revoked";
  audience: RecognitionAudience;
  includePhoto: boolean;
  photo?: RecognitionPhoto;
  permissions: RecognitionPermission[];
  createdAt: string;
  updatedAt: string;
  issuedAt?: string;
};
export type RecognitionCard = {
  id: string;
  revision: number;
  contentVersion: number;
  status: RecognitionRecord["status"];
  own: boolean;
  childId?: string;
  cohortAvailable?: boolean;
  displayName: string;
  observedOn: string;
  trip?: { id: string; title: string };
  category: { en: string; he: string };
  criteria: string;
  observation: { en: string; he: string };
  audience: RecognitionAudience;
  photo?: {
    url: string;
    width: number;
    height: number;
    caption: { en: string; he: string };
  };
  permissions?: Pick<
    RecognitionPermission,
    "audience" | "granted" | "displayName" | "allowPhoto" | "contentVersion"
  >[];
};
export type RecognitionView = {
  role: "owner" | "parent";
  cards: RecognitionCard[];
  records?: RecognitionRecord[];
  children?: {
    householdId: string;
    childId: string;
    name: string;
    departures: { id: string; title: string; date: string }[];
  }[];
};
