import { parseIdentityConfig } from '../identity/config.ts';
import { tripRuntimeConfig } from './config.ts';
import { currentTripPublicConfig, TRIP_PUBLIC_PHOTO } from './public-photo.ts';
import { sundayKeysInquiryEnabled } from './sunday-keys-release.ts';
const publishedTripAssets = new Set([
 TRIP_PUBLIC_PHOTO.src,
 '/trips/past/night-fishing-2026-11-29-640.webp', '/trips/past/night-fishing-2026-11-29-899.webp',
 '/trips/past/seminar-2026-11-22-1-640.webp', '/trips/past/seminar-2026-11-22-1-1280.webp',
 '/trips/past/seminar-2026-11-22-2-640.webp', '/trips/past/seminar-2026-11-22-2-1280.webp',
 '/trips/past/canal-2026-11-27.webp', '/trips/past/canal-2026-11-27.mp4',
]);
const identityPaths=new Set(['/api/identity/csrf','/api/identity/login','/api/identity/session','/api/identity/logout','/api/identity/logout-all','/api/identity/invites/accept','/api/identity/reset/request','/api/identity/reset/complete']);
export function individualTripReleasePath(path:string,env:Record<string,string|undefined>):boolean{
 const landing=/^\/(en|he)\/florida\/trips\/?$/.exec(path);
 if(landing)return currentTripPublicConfig(landing[1] as 'en'|'he',env)!==null;
 const sundayPage=/^\/(en|he)\/(?:florida\/trips\/keys|trips\/keys\/return)\/?$/.test(path);
 if(sundayPage&&!sundayKeysInquiryEnabled(env))return false;
 if(!(sundayPage||/^\/(en|he)\/trips(?:\/owner)?\/?$/.test(path)||/^\/api\/individual-trips(?:\/|$)/.test(path)||/^\/(en|he)\/login\/?$/.test(path)||identityPaths.has(path)))return false;
 try{tripRuntimeConfig(env,parseIdentityConfig(env));return true;}catch{return false;}
}
export function individualTripPublicAsset(path:string,method:string,env:Record<string,string|undefined>):boolean{
 if((method!=='GET'&&method!=='HEAD')||!publishedTripAssets.has(path))return false;
 return currentTripPublicConfig('en',env)!==null;
}
