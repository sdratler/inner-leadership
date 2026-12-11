import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { AppError, errorEnvelope } from '../../lib/errors.ts';
import { readJson } from '../../lib/http/json.ts';
import { verifyCsrfToken,verifyMutationOrigin } from '../../lib/security/csrf.ts';
import { SESSION_COOKIE } from '../../lib/security/session.ts';
import { enforceRateLimit,opaqueRateLimitKey,type RateLimitStore } from '../../lib/security/rate-limit.ts';
import { csrfSecret,TOKEN_PATTERN } from '../identity/crypto.ts';
import type { IdentityConfig } from '../identity/config.ts';
import type { IdentityAuthService } from '../identity/auth-service.ts';
import type { IdentitySessions } from '../identity/session-adapter.ts';
import type { Actor } from '../identity/types.ts';
import { tripCommandSchema } from './contract.ts';
import type { IndividualTripStore } from './store.ts';
import { individualTripRegistrationSchema,individualTripResendSchema,type IndividualTripRegistrationService } from './registration-service.ts';
import { individualTripIntakeClaimSchema } from './intake-contract.ts';
import { tripPurchaseSchema, type TripPurchases } from './purchases.ts';
import type { TripPurchaseWebhook } from './purchase-webhook.ts';
import { readSundayKeysInterest } from './interest-input.ts';
import type { SundayKeysInterestService } from './interest-service.ts';
import { dispatchInterestReturn, interestReturnMethods } from './interest-return-http.ts';

const methods: Record<string, readonly string[]> = {
 ...interestReturnMethods,
 '/api/individual-trips/interest': ['POST'],
 '/api/individual-trips': ['GET','POST'],
 '/api/individual-trips/register': ['POST'],
 '/api/individual-trips/resend': ['POST'],
 '/api/individual-trips/intake': ['GET','POST'],
 '/api/individual-trips/intake/dismiss': ['POST'],
 '/api/individual-trips/owner-action': ['POST'],
 '/api/individual-trips/payment': ['POST'],
 '/api/individual-trips/stripe-webhook': ['POST'],
 '/api/individual-trips/chat-grants': ['GET','POST'],
};
function successResponse(data:unknown, requestId:string, status=200) {
 return Response.json({ok:true,data,requestId,serverTime:new Date().toISOString()},{status});
}
export function tripFailureResponse(error:unknown, requestId:string) {
 const {body,status}=errorEnvelope(error,requestId);
 return secure(Response.json({...body,serverTime:new Date().toISOString()},{status}));
}

export function tripCookie(request:Request,name:string):string|undefined {
 const found=(request.headers.get('cookie')??'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(name+'='));
 const token=found.length===1?found[0]!.slice(name.length+1):'';
 return TOKEN_PATTERN.test(token)?token:undefined;
}
export const ownerTripActionSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('manual_delivery'),operationId:z.uuid(),expectedRevision:z.number().int().min(0),offerId:z.uuid(),sentAt:z.iso.datetime({offset:true}),reference:z.string().trim().min(1).max(500),shortNoticeDeadline:z.iso.datetime({offset:true}).optional()}).strict(),
 z.object({action:z.literal('attach_invoice'),operationId:z.uuid(),expectedRevision:z.number().int().min(0),offerId:z.uuid(),invoiceId:z.string().regex(/^in_[A-Za-z0-9]+$/)}).strict(),
 z.object({action:z.literal('reconcile_invoice'),operationId:z.uuid(),expectedRevision:z.number().int().min(0),offerId:z.uuid(),cashReceiptId:z.uuid().optional(),cashReceiptIds:z.array(z.uuid()).min(1).max(100).refine(ids=>new Set(ids).size===ids.length).optional()}).strict(),
]);
export type OwnerTripAction=z.infer<typeof ownerTripActionSchema>;
export interface TripHttpDependencies {
 interest?: SundayKeysInterestService;
 config:IdentityConfig;trips:IndividualTripStore;registration:IndividualTripRegistrationService;
 sessions:IdentitySessions;auth:IdentityAuthService;limits:RateLimitStore;
 capabilities:{stripeLookup:boolean;mailAdmission:boolean;ownerChat:boolean;siteChat?:boolean;cardPurchase?:boolean};
 purchases?:TripPurchases; purchaseWebhook?:TripPurchaseWebhook;
 ownerAction(actor:Actor,input:OwnerTripAction):Promise<unknown>;
 chat?:{grant(actor:Actor,input:unknown):Promise<unknown>;revoke(actor:Actor,id:string):Promise<unknown>};
 siteChat?:{connect(actor:Actor,input:unknown):Promise<unknown>;revoke(actor:Actor,callerId:string):Promise<unknown>;connections(actor:Actor):Promise<unknown>};
}
function secure(response:Response):Response{
 response.headers.set('Cache-Control','private, no-store');response.headers.set('Referrer-Policy','no-referrer');
 response.headers.set('X-Content-Type-Options','nosniff');response.headers.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");return response;
}
/** The public form saves an intake. Household access always passes
 * native session, verified-adult and explicit program-membership checks. */
export class IndividualTripsHttp {
 constructor(private readonly deps:TripHttpDependencies){}
 private async limit(subject:string,max:number,window=900000){await enforceRateLimit(this.deps.limits,opaqueRateLimitKey('individual-trips:'+subject,this.deps.config.rateLimitKey),max,window);}
 async handle(request:Request):Promise<Response>{
  const requestId=randomUUID();
  try{
   const {config}=this.deps,url=new URL(request.url),path=url.pathname;
   if(!config.enabled)throw new AppError('UNAVAILABLE');
   if(url.origin!==config.origin||url.search)throw new AppError('INVALID_REQUEST');
   if(!methods[path]?.includes(request.method))throw new AppError('NOT_FOUND');
   if((path==='/api/individual-trips/interest'||Object.hasOwn(interestReturnMethods,path))&&!this.deps.interest)throw new AppError('NOT_FOUND');
   if(path==='/api/individual-trips/stripe-webhook'){
    if(!this.deps.purchaseWebhook)throw new AppError('NOT_FOUND');
    return secure(await this.deps.purchaseWebhook.handle(request));
   }
   if(request.method==='POST')verifyMutationOrigin(request,config.origin);
   if(Object.hasOwn(interestReturnMethods,path)){
    return secure(await dispatchInterestReturn(path,request,requestId,this.deps,tripCookie));
   }
   if(path==='/api/individual-trips/register'||path==='/api/individual-trips/resend'||path==='/api/individual-trips/interest'){
    const token=tripCookie(request,'__Host-ls-preauth');if(!token)throw new AppError('FORBIDDEN');
    verifyCsrfToken(request.headers.get('x-csrf-token'),csrfSecret(token,config.csrfKey,'preauth'));
    await this.deps.auth.assertPreauth(token);
    if(path==='/api/individual-trips/interest'){
     await this.limit('keys-interest-campaign',30,3600000);
     const input=await readSundayKeysInterest(request);
     await this.limit('keys-interest-email:'+input.adultEmail,5,3600000);
     const binding=opaqueRateLimitKey('keys-interest:'+token,config.rateLimitKey);
     try {
      const receipt=await this.deps.interest!.save(input,binding);
      return secure(successResponse(receipt,requestId,202));
     }catch(error){throw error instanceof AppError ? error : new AppError('UNAVAILABLE');}
    }
    await this.limit('registration-shared-network',30,3600000);
    if(path.endsWith('/resend')){
     const input=await readJson(request,individualTripResendSchema);
     await this.limit('registration-email:'+input.email,5,3600000);
     return secure(successResponse(await this.deps.registration.resend(input,requestId),requestId,202));
    }
    const input=await readJson(request,individualTripRegistrationSchema);
    await this.limit('registration-email:'+input.email,5,3600000);
    return secure(successResponse(await this.deps.registration.register(input,requestId),requestId,202));
   }
   const token=tripCookie(request,SESSION_COOKIE);if(!token)throw new AppError('UNAUTHENTICATED');
   const actor=await this.deps.sessions.actor(token);
   await this.limit('account:'+actor.id,150);
   if(path==='/api/individual-trips/intake/dismiss'){
    verifyCsrfToken(request.headers.get('x-csrf-token'),this.deps.sessions.csrf(token));
    const {operationId}=await readJson(request,z.object({operationId:z.uuid()}).strict());
    return secure(successResponse(await this.deps.trips.dismissIntake(actor,operationId),requestId));
   }
   if(path==='/api/individual-trips/intake'){
    if(request.method==='GET')return secure(successResponse(await this.deps.trips.pendingIntakes(actor),requestId));
    verifyCsrfToken(request.headers.get('x-csrf-token'),this.deps.sessions.csrf(token));
    const claim=await readJson(request,individualTripIntakeClaimSchema);
    return secure(successResponse(await this.deps.trips.claimIntake(actor,claim),requestId));
   }
   if(request.method==='GET'&&path.endsWith('/chat-grants')){
    if(!this.deps.siteChat||!this.deps.capabilities.siteChat)throw new AppError('UNAVAILABLE');
    return secure(successResponse(await this.deps.siteChat.connections(actor),requestId));
   }
   if(request.method==='GET'){
    const owner=actor.role==='practitioner'?await this.deps.trips.ownerWorkspace(actor):null;
    const state=owner?.state??await this.deps.trips.read(actor);
    return secure(successResponse({role:owner?'owner':'parent',state,...(owner?{contacts:owner.contacts}:{}),capabilities:owner?this.deps.capabilities:{stripeLookup:false,mailAdmission:false,ownerChat:false,...(this.deps.purchases?{cardPurchase:true}:{})}},requestId));
   }
   verifyCsrfToken(request.headers.get('x-csrf-token'),this.deps.sessions.csrf(token));
   if(path==='/api/individual-trips/payment'){
    if(!this.deps.purchases)throw new AppError('UNAVAILABLE');
    await this.limit('purchase:'+actor.id,20,60000);
    return secure(successResponse(await this.deps.purchases.execute(actor,await readJson(request,tripPurchaseSchema)),requestId));
   }
   if(path.endsWith('/chat-grants')){
    const input=await readJson(request,z.discriminatedUnion('action',[
     z.object({action:z.literal('create'),callerId:z.string(),minutes:z.number(),write:z.boolean()}).strict(),
     z.object({action:z.literal('revoke'),grantId:z.uuid()}).strict(),
     z.object({action:z.literal('connect_site'),callerId:z.string(),minutes:z.number().int().min(1).max(30)}).strict(),
     z.object({action:z.literal('revoke_site'),callerId:z.string()}).strict(),
    ]));
    if(input.action==='connect_site'||input.action==='revoke_site'){
     if(!this.deps.siteChat||!this.deps.capabilities.siteChat)throw new AppError('UNAVAILABLE');
     return secure(successResponse(input.action==='connect_site'?await this.deps.siteChat.connect(actor,{callerId:input.callerId,minutes:input.minutes}):await this.deps.siteChat.revoke(actor,input.callerId),requestId));
    }
    if(!this.deps.chat||!this.deps.capabilities.ownerChat)throw new AppError('UNAVAILABLE');
    return secure(successResponse(input.action==='create'?await this.deps.chat.grant(actor,{callerId:input.callerId,minutes:input.minutes,write:input.write}):await this.deps.chat.revoke(actor,input.grantId),requestId));
   }
   if(path.endsWith('/owner-action')){
    // read() repeats fresh native owner scope, before any provider request.
    await this.deps.trips.read(actor);
    if(actor.id!==this.deps.trips.config.ownerAccountId||actor.role!=='practitioner')throw new AppError('NOT_FOUND');
    return secure(successResponse(await this.deps.ownerAction(actor,await readJson(request,ownerTripActionSchema)),requestId));
   }
   const input=await readJson(request,z.object({command:tripCommandSchema,adultConfirmed:z.literal(true).optional()}).strict());
   // Invoice identity, URL and money come exclusively from a verified lookup.
   if(input.command.type==='invoice.attach')throw new AppError('FORBIDDEN');
   return secure(successResponse(await this.deps.trips.execute(actor,input.command,input.adultConfirmed===true),requestId));
  }catch(error){
   const response=tripFailureResponse(error,requestId);
   if(response.status===429 && new URL(request.url).pathname==='/api/individual-trips/interest')response.headers.set('Retry-After','3600');
   return response;
  }
 }
}
