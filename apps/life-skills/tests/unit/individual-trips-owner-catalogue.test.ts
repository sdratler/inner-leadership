import { describe, expect, it } from 'vitest';
import { tripLocalFields, tripLocalInstant, tripMoneyToMinor } from '../../src/features/individual-trips/owner-catalogue-form.ts';

describe('owner actual date and price fields', () => {
  it('uses New York daylight-saving rules rather than the browser host zone', () => {
    expect(tripLocalInstant('2027-06-14', '08:00')).toBe('2027-06-14T12:00:00.000Z');
    expect(tripLocalInstant('2026-12-13', '08:00')).toBe('2026-12-13T13:00:00.000Z');
    expect(tripLocalFields('2027-06-14T12:00:00.000Z')).toEqual({ date: '2027-06-14', time: '08:00' });
  });
  it('rejects nonexistent, repeated and invalid local times instead of silently changing a trip', () => {
    expect(() => tripLocalInstant('2027-03-14', '02:30')).toThrow();
    expect(() => tripLocalInstant('2027-11-07', '01:30')).toThrow();
    expect(() => tripLocalInstant('2027-02-30', '08:00')).toThrow();
    expect(() => tripLocalInstant('2027-06-14', '25:00')).toThrow();
  });
  it('converts actual configured component USD prices without float rounding or inferred discounts', () => {
    expect(tripMoneyToMinor('123.45')).toBe(12345); expect(tripMoneyToMinor('150')).toBe(15000); expect(tripMoneyToMinor('0.01')).toBe(1);
    for (const invalid of ['', '0', '-1', '100.001', '1e3', 'NaN', '1000001']) expect(() => tripMoneyToMinor(invalid)).toThrow();
  });
});
