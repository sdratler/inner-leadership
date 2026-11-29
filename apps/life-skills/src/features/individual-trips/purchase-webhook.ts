import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import type { TripInvoiceProvider } from './invoice-provider.ts';
import type { IndividualTripStore } from './store.ts';

const invoiceEvent = z.object({ id: z.string().regex(/^evt_[A-Za-z0-9]+$/), type: z.string(), livemode: z.boolean(), account: z.string().optional(),
  data: z.object({ object: z.object({ id: z.string(), object: z.string(), metadata: z.record(z.string(),z.string()).nullish() }) }) });
const events = new Set(['invoice.paid','invoice.payment_succeeded','invoice.voided','invoice.marked_uncollectible']);

export class TripPurchaseWebhook {
  constructor(private readonly trips: IndividualTripStore, private readonly provider: TripInvoiceProvider,
    private readonly secret: string, private readonly accountId: string, private readonly live: boolean) {}
  async handle(request: Request) {
    if (request.method !== 'POST' || !request.body || request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') throw new AppError('INVALID_REQUEST');
    const signature = request.headers.get('stripe-signature');
    if (!signature || signature.length > 1024) throw new AppError('FORBIDDEN');
    const parts = signature.split(','), stamps = parts.filter(item => /^t=\d{10,11}$/.test(item));
    if (stamps.length !== 1) throw new AppError('FORBIDDEN');
    const stamp = stamps[0]!.slice(2);
    if (Math.abs(Math.floor(this.trips.clock.now().getTime() / 1000) - Number(stamp)) > 300) throw new AppError('FORBIDDEN');
    const reader = request.body.getReader(), chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        size += item.value.byteLength;
        if (size > 256_000) { await reader.cancel(); throw new AppError('PAYLOAD_TOO_LARGE'); }
        chunks.push(Buffer.from(item.value));
      }
    } finally { reader.releaseLock(); }
    const bytes = Buffer.concat(chunks);
    const digest = createHmac('sha256', this.secret).update(stamp + '.').update(bytes).digest();
    if (!parts.some(part => /^v1=[a-fA-F0-9]{64}$/.test(part) && timingSafeEqual(Buffer.from(part.slice(3),'hex'),digest))) throw new AppError('FORBIDDEN');
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new AppError('INVALID_REQUEST'); }
    const event = invoiceEvent.safeParse(value);
    if (!event.success) throw new AppError('INVALID_REQUEST');
    const { data, type, livemode, account } = event.data;
    if (livemode !== this.live || (account && account !== this.accountId)) throw new AppError('FORBIDDEN');
    if (events.has(type) && data.object.object === 'invoice' && /^in_[A-Za-z0-9]+$/.test(data.object.id) &&
       data.object.metadata?.fishing_workspace_id === this.trips.config.workspaceId && data.object.metadata?.fishing_order_id) {
      await this.trips.settlePurchase(await this.provider.lookup(data.object.id));
    }
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
}
