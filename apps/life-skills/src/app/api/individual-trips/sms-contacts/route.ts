import {canonicalForwardedRequest} from '../../../../features/integration/canonical-forwarded-request.ts';
import {individualTripsRuntime} from '../../../../features/individual-trips/runtime.ts';
import {tripCookie,tripFailureResponse} from '../../../../features/individual-trips/http.ts';
import {FishingSmsStore} from '../../../../features/fishing-sms/store.ts';
import {fishingSmsOwnerEnabled} from '../../../../features/fishing-sms/config.ts';
import {fishingSmsContactGroup, fishingSmsLabelAction, runFishingSmsLabelAction} from '../../../../features/fishing-sms/phone-label-server.ts';
import {AppError} from '../../../../lib/errors.ts';
import {newRequestId} from '../../../../lib/ids.ts';
import {readJson,successResponse} from '../../../../lib/http/json.ts';
import {verifyMutationOrigin,verifyCsrfToken} from '../../../../lib/security/csrf.ts';
import {SESSION_COOKIE} from '../../../../lib/security/session.ts';
import {enforceRateLimit, opaqueRateLimitKey} from '../../../../lib/security/rate-limit.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(raw: Request) {
  const requestId = newRequestId();
  try {
    if (!fishingSmsOwnerEnabled()) throw new AppError('NOT_FOUND');
    const req=canonicalForwardedRequest(raw), url=new URL(req.url);
    const {identity,config,trips}=await individualTripsRuntime();
    if (!identity.config.enabled) throw new AppError('UNAVAILABLE');
    if (url.origin!==identity.config.origin || url.search) throw new AppError('INVALID_REQUEST');
    verifyMutationOrigin(req,identity.config.origin);
    const token=tripCookie(req,SESSION_COOKIE);
    if(!token) throw new AppError('UNAUTHENTICATED');
    const actor=await identity.services.sessions.actor(token);
    if(actor.role!=='practitioner' || actor.id!==config.ownerAccountId || actor.workspaceId!==config.workspaceId) throw new AppError('NOT_FOUND');
    verifyCsrfToken(req.headers.get('x-csrf-token'),identity.services.sessions.csrf(token));
    await enforceRateLimit(identity.services.limits,opaqueRateLimitKey('fishing-sms-contacts:'+actor.id,identity.config.rateLimitKey),60,900000);
    const action=await readJson(req,fishingSmsLabelAction,1024);
    const provider=action.action==='label'?fishingSmsContactGroup(process.env):null;
    const result=await runFishingSmsLabelAction(new FishingSmsStore(trips),actor,action,provider);
    if(result.kind==='status') return successResponse({status:result.status},requestId);
    return new Response(result.csv,{headers:{
      'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="fishing-sms-contacts.csv"',
      'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    }});
  } catch(error) { return tripFailureResponse(error,requestId); }
}
