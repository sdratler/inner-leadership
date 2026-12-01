import {z} from 'zod';
import {AppError} from '../../../../lib/errors.ts';
import {newRequestId} from '../../../../lib/ids.ts';
import {failureResponse, readJson, successResponse} from '../../../../lib/http/json.ts';
import {authorizeFishingSmsBridge, fishingSmsConfig} from '../../../../features/fishing-sms/config.ts';
import {FishingSmsStore} from '../../../../features/fishing-sms/store.ts';
import {fishingSmsInbound} from '../../../../features/fishing-sms/contract.ts';
import {individualTripsRuntime} from '../../../../features/individual-trips/runtime.ts';
import {canonicalForwardedRequest} from '../../../../features/integration/canonical-forwarded-request.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const operation = z.discriminatedUnion('action', [
  z.strictObject({action: z.literal('ingest'), event: fishingSmsInbound}),
  z.strictObject({action: z.literal('active'), cursor: z.uuid().optional()}),
  z.strictObject({action: z.literal('reserve'), replyId: z.uuid()}),
  z.strictObject({action: z.literal('finish'), replyId: z.uuid(), outcome: z.enum(['accepted', 'unknown'])}),
]);

export async function POST(request: Request) {
  const requestId = newRequestId();
  try {
    const config = fishingSmsConfig();
    if (!config) throw new AppError('NOT_FOUND');
    const canonical = canonicalForwardedRequest(request);
    if (new URL(canonical.url).origin !== 'https://life-skills.bneineviimacademy.org') throw new AppError('FORBIDDEN');
    authorizeFishingSmsBridge(canonical, config);
    const input = await readJson(canonical, operation, 12_288);
    const store = new FishingSmsStore((await individualTripsRuntime()).trips);
    switch (input.action) {
      case 'ingest': {
        if (input.event.accountId !== config.accountId || input.event.phone === config.phone)
          throw new AppError('FORBIDDEN');
        return successResponse(await store.ingest(input.event, {manualOnly: config.mode === 'google-voice-manual'}), requestId);
      }
      case 'active': {
        const {chats, nextCursor} = await store.activeChats(config.accountId, input.cursor);
        return successResponse({items:chats, nextCursor}, requestId);
      }
      case 'reserve':
        if (config.mode !== 'google-messages') throw new AppError('FORBIDDEN');
        return successResponse(await store.reserveReply(input.replyId, config.accountId), requestId);
      case 'finish':
        if (config.mode !== 'google-messages') throw new AppError('FORBIDDEN');
        await store.finishReply(input.replyId, input.outcome, config.accountId);
        return successResponse({recorded:true}, requestId);
    }
  } catch (error) {
    return failureResponse(error, requestId);
  }
}
