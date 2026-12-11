import { randomUUID } from 'node:crypto';
import { expect,it } from 'vitest';
import { opaqueToken } from '../../src/features/identity/crypto.ts';
import { individualTripReleasePath,individualTripPublicAsset } from '../../src/features/individual-trips/route-admission.ts';
import { currentTripPublicConfig,TRIP_PUBLIC_PHOTO } from '../../src/features/individual-trips/public-photo.ts';
import { tripRuntimeConfig } from '../../src/features/individual-trips/config.ts';
import { parseIdentityConfig } from '../../src/features/identity/config.ts';
import { securityHeaders } from '../../src/lib/security/headers.ts';
const workspace=randomUUID(),env={LS_IDENTITY_ENABLED:'true',LS_APP_ORIGIN:'https://life-skills.bneineviimacademy.org',LS_IDENTITY_WORKSPACE_ID:workspace,LS_IDENTITY_DATA_KEYS:JSON.stringify({synthetic:opaqueToken()}),LS_IDENTITY_ACTIVE_KEY_ID:'synthetic',LS_IDENTITY_CSRF_KEY:opaqueToken(),LS_IDENTITY_LOOKUP_KEY:opaqueToken(),LS_IDENTITY_RATE_KEY:opaqueToken(),LS_INDIVIDUAL_TRIPS_ENABLED:'true',LS_INDIVIDUAL_TRIPS_WORKSPACE_ID:workspace,LS_INDIVIDUAL_TRIPS_OWNER_ACCOUNT_ID:randomUUID()};
it('admits the exact bilingual Sunday entry and return only on the configured Fishing release',()=>{
 const active={...env,LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED:'true',LS_SUNDAY_KEYS_INQUIRY_ENABLED:'true'};
 for(const locale of ['en','he']){
  for(const path of [`/${locale}/florida/trips/keys`,`/${locale}/trips/keys/return`]){
   expect(individualTripReleasePath(path,active)).toBe(true);
   for(const key of ['LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED','LS_INDIVIDUAL_TRIPS_ENABLED','LS_SUNDAY_KEYS_INQUIRY_ENABLED','LS_IDENTITY_ENABLED']){
    expect(individualTripReleasePath(path,{...active,[key]:'false'})).toBe(false);
   }
   expect(individualTripReleasePath(path+'/arbitrary',active)).toBe(false);
  }
 }
 expect(individualTripReleasePath('/en/florida/trips/keys',{...env,LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED:'true'})).toBe(false);
});
it('admits only the configured Fishing paths and authentication entry points',()=>{
 for(const path of ['/en/trips','/he/trips/owner','/api/individual-trips','/api/individual-trips/register','/api/individual-trips/owner-action','/api/individual-trips/chat-grants','/en/login','/api/identity/session'])expect(individualTripReleasePath(path,env)).toBe(true);
 for(const path of ['/api/private/bna-inquiries','/en/app','/he/family','/api/identity/accounts/revoke','/api/payments','/fish','/api/individual-trips-other'])expect(individualTripReleasePath(path,env)).toBe(false);
 for(const override of [{LS_INDIVIDUAL_TRIPS_ENABLED:'false'},{LS_INDIVIDUAL_TRIPS_WORKSPACE_ID:randomUUID()},{LS_INDIVIDUAL_TRIPS_OWNER_ACCOUNT_ID:''},{LS_IDENTITY_ENABLED:'false'}])expect(individualTripReleasePath('/en/trips',{...env,...override})).toBe(false);
 expect(()=>tripRuntimeConfig({...env,LS_INDIVIDUAL_TRIPS_WORKSPACE_ID:randomUUID()},parseIdentityConfig(env))).toThrow();
});
it('admits the dated gallery exports and scopes video permission to current public pages',()=>{
 const publicEnv={...env,LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED:'true'};
 const gallery='/trips/past/';
 for(const filename of ['night-fishing-2026-11-29-640.webp','night-fishing-2026-11-29-899.webp','seminar-2026-11-22-1-640.webp','seminar-2026-11-22-1-1280.webp','seminar-2026-11-22-2-640.webp','seminar-2026-11-22-2-1280.webp','canal-2026-11-27.webp','canal-2026-11-27.mp4']){
  for(const method of ['GET','HEAD'])expect(individualTripPublicAsset(gallery+filename,method,publicEnv)).toBe(true);
  expect(individualTripPublicAsset(gallery+filename,'POST',publicEnv)).toBe(false);
  expect(individualTripPublicAsset(gallery+filename,'GET',env)).toBe(false);
 }
 for(const filename of ['','original.jpg','canal-2026-11-27.mp4.extra','seminar-2026-11-22-3-640.webp'])
  expect(individualTripPublicAsset(gallery+filename,'GET',publicEnv)).toBe(false);
 const csp=(galleryMode?:'native'|'gateway')=>securityHeaders('AAAAAAAAAAAAAAAAAAAAAA==',false,true,galleryMode)['Content-Security-Policy']!;
 expect(csp()).not.toContain('media-src');
 expect(csp('native')).toContain("media-src 'self';");
 expect(csp('gateway')).toContain("media-src 'self' https://life-skills.bneineviimacademy.org/trips/past/canal-2026-11-27.mp4;");
 expect(csp('gateway')).toContain("connect-src 'self';");
});
it('admits only the exact hash-bound publication export with public and runtime gates open',()=>{
 const publicEnv={...env,LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED:'true'};
 for(const locale of ['en','he'] as const){
  expect(currentTripPublicConfig(locale,env)).toBeNull();
  expect(currentTripPublicConfig(locale,publicEnv)).toMatchObject({publicUrl:`${env.LS_APP_ORIGIN}/${locale}/florida/trips`,photo:{src:env.LS_APP_ORIGIN+TRIP_PUBLIC_PHOTO.src,width:1600,height:1200}});
  expect(individualTripReleasePath(`/${locale}/florida/trips`,publicEnv)).toBe(true);
  expect(individualTripReleasePath(`/${locale}/florida/trips/`,publicEnv)).toBe(true);
 }
 for(const method of ['GET','HEAD'])expect(individualTripPublicAsset(TRIP_PUBLIC_PHOTO.src,method,publicEnv)).toBe(true);
 for(const method of ['POST','PUT','PATCH','DELETE','OPTIONS','get'])expect(individualTripPublicAsset(TRIP_PUBLIC_PHOTO.src,method,publicEnv)).toBe(false);
 for(const path of ['/trips/other.jpg',TRIP_PUBLIC_PHOTO.src+'?download=1',TRIP_PUBLIC_PHOTO.src+'/','/trips/private.jpg','/trips/%2e%2e/private.jpg'])expect(individualTripPublicAsset(path,'GET',publicEnv)).toBe(false);
 expect(individualTripPublicAsset(TRIP_PUBLIC_PHOTO.src,'GET',{...publicEnv,LS_INDIVIDUAL_TRIPS_PUBLIC_ENABLED:'false'})).toBe(false);
 for(const override of [{LS_INDIVIDUAL_TRIPS_ENABLED:'false'},{LS_IDENTITY_ENABLED:'false'},{LS_INDIVIDUAL_TRIPS_WORKSPACE_ID:randomUUID()}]){
  const held={...publicEnv,...override};
  expect(individualTripPublicAsset(TRIP_PUBLIC_PHOTO.src,'GET',held)).toBe(true);
  expect(individualTripReleasePath('/en/florida/trips',held)).toBe(true);
  expect(individualTripReleasePath('/en/trips/owner',held)).toBe(false);
  expect(individualTripReleasePath('/api/individual-trips/register',held)).toBe(false);
 }
});
