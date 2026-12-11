import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { AppError } from '../../lib/errors.ts';
import { readJsonText } from '../../lib/http/json.ts';

export type SundayKeysInterestInput = {
  campaign: 'jlfa-keys-sunday-interest';
  target: 'general';
  receipt: { saved: true; booking: false; charge: false; access: 'pending' };
  operationId: string;
  product: 'keys_sunday';
  locale: 'en' | 'he';
  adultEmail: string;
  consent: { reply: true; version: 'interest-reply-v1' };
  pickupArea?: 'north_miami_beach' | 'boca' | 'hollywood' | 'miami_beach';
};

/** The packaged Go program owns the public wire contract. It has no database,
 * environment credentials, network calls or incidental logs of inquiry data. */
export async function readSundayKeysInterest(request: Request): Promise<SundayKeysInterestInput> {
  const raw = await readJsonText(request, 4096);
  const binary = join(process.cwd(), 'bin', process.platform === 'win32' ? 'keys-interest.exe' : 'keys-interest');
  return new Promise((resolve, reject) => {
    const child = execFile(binary, [], { env: { NODE_ENV: 'production' }, windowsHide: true, timeout: 5000, maxBuffer: 8192, encoding: 'utf8' }, (error, stdout) => {
      if (error) {
        const code = error.code === 2 ? 'INVALID_REQUEST' : error.code === 3 ? 'CONFLICT' : 'UNAVAILABLE';
        reject(new AppError(code));
        return;
      }
      try { resolve(JSON.parse(stdout) as SundayKeysInterestInput); }
      catch { reject(new AppError('UNAVAILABLE')); }
    });
    child.stdin?.on('error', () => reject(new AppError('UNAVAILABLE')));
    child.stdin?.end(raw, 'utf8');
  });
}
