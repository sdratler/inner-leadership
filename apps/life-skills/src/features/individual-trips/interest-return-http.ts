import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import { readJson } from '../../lib/http/json.ts';
import { verifyCsrfToken } from '../../lib/security/csrf.ts';
import { enforceRateLimit, opaqueRateLimitKey } from '../../lib/security/rate-limit.ts';
import { SESSION_COOKIE } from '../../lib/security/session.ts';
import { blindEmail, csrfSecret, TOKEN_PATTERN } from '../identity/crypto.ts';
import { freshActor } from '../identity/data.ts';
import type { tripCookie, TripHttpDependencies } from './http.ts';
import { interestClaimSchema, needsInterestHousehold, verifyInterestReturn } from './interest-return.ts';
import { sundayReturnCookie, validSetupProof } from './interest-return-proof.ts';
import { individualTripRegistrationSchema } from './registration-service.ts';
import { tripProfileSchema } from './contract.ts';

const exchange = '/api/individual-trips/interest/return';
const prepare = exchange + '/prepare';
const claim = exchange + '/claim';
const register=exchange+'/register', household=exchange+'/household';
export const interestReturnMethods: Record<string, readonly string[]> = {
  [exchange]: ['POST'], [prepare]: ['POST'], [claim]: ['POST'], [register]:['POST'], [household]:['POST'],
};
function reply(data:unknown, requestId:string, cookie?:string, status=200) {
  const response = Response.json({ok:true,data,requestId,serverTime:new Date().toISOString()},{status});
  if (cookie !== undefined) response.headers.set('Set-Cookie',
    `${sundayReturnCookie}=${cookie}; Max-Age=${cookie ? 1800 : 0}; Path=/; HttpOnly; Secure; SameSite=Strict`);
  return response;
}

/** Called by IndividualTripsHttp after its method, release, origin and mutation-origin checks. */
export async function dispatchInterestReturn(path:string, request:Request, requestId:string,
  deps:TripHttpDependencies, readCookie:typeof tripCookie) {
  if (!Object.hasOwn(interestReturnMethods,path) || request.method !== 'POST') throw new AppError('NOT_FOUND');
  const limit = (scope:string, maximum:number) => enforceRateLimit(deps.limits,
    opaqueRateLimitKey('keys-interest-return:' + scope,deps.config.rateLimitKey), maximum, 900000);
  const proof = readCookie(request,sundayReturnCookie);
  if (path === exchange || path === register) {
    const preauth = readCookie(request,'__Host-ls-preauth');
    if (!preauth) throw new AppError('FORBIDDEN');
    verifyCsrfToken(request.headers.get('x-csrf-token'), csrfSecret(preauth,deps.config.csrfKey,'preauth'));
    await deps.auth.assertPreauth(preauth);
    await limit('preauth:' + preauth, 12);
    if (path === register) {
      const input=await readJson(request,individualTripRegistrationSchema.omit({intake:true}),1024);
      await limit('setup-network',30);
      await limit('setup-email:'+input.email,5);
      if (proof) await deps.registration.register(input,requestId,
        tx=>validSetupProof(tx,deps.config.workspaceId,proof,input.locale,blindEmail(input.email,deps.config.lookupKey)));
      return reply({accepted:true},requestId,undefined,202);
    }
    const {token} = await readJson(request, z.object({token:z.string().regex(TOKEN_PATTERN)}).strict(), 256);
    // The cookie only carries the fragment across the existing login redirect.
    // No public request checks a token, mailbox, interest or household.
    return reply({received:true}, requestId, token);
  }
  const session = readCookie(request, SESSION_COOKIE);
  if (!session) throw new AppError('UNAUTHENTICATED');
  const actor = await deps.sessions.actor(session);
  verifyCsrfToken(request.headers.get('x-csrf-token'), deps.sessions.csrf(session));
  await limit('account:' + actor.id, 40);
  if (path === prepare) {
    const {locale} = await readJson(request,z.object({locale:z.enum(['en','he'])}).strict(),128);
    if (proof && await needsInterestHousehold(deps.trips,actor,proof,locale)) return reply({needsHousehold:true},requestId);
    return reply(await verifyInterestReturn(deps.trips,actor,proof,locale), requestId);
  }
  if (!proof) throw new AppError('NOT_FOUND');
  if (path === household) {
    const input=await readJson(request,z.object({locale:z.enum(['en','he']),operationId:z.uuid(),adultConfirmed:z.literal(true),
      profile:tripProfileSchema.extend({contactConsent:z.literal(true),marketingConsent:z.literal(false)})}).strict(),2048);
    const saved=await deps.trips.execute(actor,{type:'household.create',operationId:input.operationId,expectedRevision:0,profile:input.profile},true,
      async tx=>{
        const current=await freshActor(tx,actor,deps.trips.clock.now());
        if(!await validSetupProof(tx,actor.workspaceId,proof,input.locale,current.emailBlind))throw new AppError('NOT_FOUND');
      });
    return reply({created:true,householdId:saved.householdId},requestId);
  }
  const selected = await readJson(request,interestClaimSchema,1024);
  return reply(await verifyInterestReturn(deps.trips,actor,proof,selected.locale,selected), requestId, '');
}
