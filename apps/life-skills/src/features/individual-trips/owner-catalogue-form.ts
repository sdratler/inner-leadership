import { TRIP_TIME_ZONE } from './contract.ts';

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TRIP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export function tripLocalFields(value: string): { date: string; time: string } {
  const parts = formatter.formatToParts(new Date(value)),
    part = (name: string) => parts.find((row) => row.type === name)!.value;
  return { date: [part('year'), part('month'), part('day')].join('-'), time: [part('hour'), part('minute')].join(':') };
}
/** Resolve against the browser's actual IANA New York rules, never host timezone.
 * An ambiguous fall-back hour or nonexistent spring time requires correction. */
export function tripLocalInstant(date: string, time: string): string {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw Error('INVALID_LOCAL_TIME');
  const base = Date.parse(date + 'T' + time + ':00Z');
  if (!Number.isFinite(base) || new Date(base).toISOString().slice(0, 16) !== date + 'T' + time)
    throw Error('INVALID_LOCAL_TIME');
  const candidates: string[] = [];
  for (let hours = -14; hours <= 14; hours++) {
    const candidate = new Date(base + hours * 3600000).toISOString(),
      local = tripLocalFields(candidate);
    if (local.date === date && local.time === time) candidates.push(candidate);
  }
  if (candidates.length !== 1) throw Error('AMBIGUOUS_OR_INVALID_LOCAL_TIME');
  return candidates[0]!;
}
export function tripMoneyToMinor(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw Error('INVALID_PRICE');
  const [whole, decimal = ''] = value.split('.'),
    amount = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000) throw Error('INVALID_PRICE');
  return amount;
}
