import 'server-only';
import {createHash, timingSafeEqual} from 'node:crypto';
import {AppError} from '../../lib/errors.ts';

export const FISHING_SMS_LABEL = 'Fishing Academy – SMS';
export type FishingSmsMode = 'google-messages' | 'google-voice-manual';
type Environment = Record<string, string | undefined>;
export type FishingSmsConfig = {
  accountId: string;
  phone: string;
  mode: FishingSmsMode;
  keyDigest: string;
};

export function fishingSmsConfig(env: Environment = process.env): FishingSmsConfig | null {
  if (env.LS_FISHING_SMS_ENABLED !== 'true') return null;
  const accountId = env.LS_FISHING_SMS_ACCOUNT_ID;
  const phone = env.LS_FISHING_SMS_PHONE;
  const mode = env.LS_FISHING_SMS_MODE;
  const keyDigest = env.LS_FISHING_SMS_BRIDGE_SHA256;
  if (!accountId || !/^[\x21-\x7e]{1,180}$/.test(accountId) ||
      !phone || !/^\+[1-9]\d{7,14}$/.test(phone) ||
      (mode !== 'google-messages' && mode !== 'google-voice-manual') ||
      !keyDigest || !/^[a-f0-9]{64}$/.test(keyDigest)) return null;
  return {accountId, phone, mode, keyDigest};
}

export function publishedFishingSmsNumber(env: Environment = process.env): string | undefined {
  // Publication is bound to the tested line and account. Switching connections
  // requires a new public-line check even when the worker credential is reused.
  const config = fishingSmsConfig(env);
  if (!config || env.LS_FISHING_SMS_FORM_PUBLISHED !== 'true' ||
      env.LS_FISHING_SMS_VERIFIED_PHONE !== config.phone ||
      env.LS_FISHING_SMS_VERIFIED_ACCOUNT !== config.accountId) return undefined;
  return config.phone;
}

export function fishingSmsOwnerEnabled(env: Environment = process.env): boolean {
  return env.LS_FISHING_SMS_OWNER_ENABLED === 'true' || fishingSmsConfig(env) !== null;
}

export function authorizeFishingSmsBridge(request: Request, config: FishingSmsConfig): void {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') || '')?.[1];
  if (!token || !timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(config.keyDigest, 'hex')))
    throw new AppError('UNAUTHENTICATED');
  if (request.headers.get('x-fishing-sms-account') !== config.accountId ||
      request.headers.get('x-fishing-sms-line') !== config.phone ||
      request.headers.get('x-fishing-sms-mode') !== config.mode ||
      request.headers.has('cookie') || request.headers.has('origin')) throw new AppError('FORBIDDEN');
}
