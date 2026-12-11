export function sundayKeysInquiryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.LS_SUNDAY_KEYS_INQUIRY_ENABLED === 'true'
    && env.LS_INDIVIDUAL_TRIPS_ENABLED === 'true'
    && env.LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED === 'true';
}
