import 'server-only';
import {cache} from 'react';
import {headers} from 'next/headers';
import {AppError} from '../../lib/errors.ts';
import {SESSION_COOKIE} from '../../lib/security/session.ts';
import type {Locale} from '../../lib/locale.ts';
import {TOKEN_PATTERN} from '../identity/crypto.ts';
import {identityRuntime} from '../identity/runtime.ts';
import {freshActor} from '../identity/data.ts';
import {one} from '../identity/store.ts';
import {tripRuntimeConfig} from '../individual-trips/config.ts';
import {IndividualTripStore} from '../individual-trips/store.ts';
import {isCaseId} from '../../ui/workspace/navigation-model.ts';

/** A presentation selection only. Existing handlers still own every permission.
 * No claimed role, email, host, browser flag or PR244 CRM cutover is authority. */
export const fishingOwnerWorkspace=cache(async():Promise<boolean>=>{
  if(process.env.LS_INDIVIDUAL_TRIPS_ENABLED!=='true')return false;
  const values=(new Headers(await headers()).get('cookie')??'').split(';').map(value=>value.trim())
    .filter(value=>value.startsWith(SESSION_COOKIE+'='));
  if(values.length!==1)return false;
  const token=values[0]!.slice(SESSION_COOKIE.length+1);
  if(!TOKEN_PATTERN.test(token))return false;
  const identity=await identityRuntime();
  let actor;
  try{actor=await identity.services.sessions.actor(token);}
  catch(error){if(error instanceof AppError&&error.code==='UNAUTHENTICATED')return false;throw error;}
  if(actor.role!=='practitioner'||actor.id!==process.env.LS_INDIVIDUAL_TRIPS_OWNER_ACCOUNT_ID
      ||actor.workspaceId!==process.env.LS_INDIVIDUAL_TRIPS_WORKSPACE_ID)return false;
  const config=tripRuntimeConfig(process.env,identity.config);
  if(config.ownerAccountId!==process.env.LS_PROVIDER_INDEX_OWNER_ACCOUNT_ID)throw new AppError('UNAVAILABLE');
  // Rechecks current native session, verified adult and exact owner in one
  // native transaction. Failure cannot fall back to the retired/demo surface.
  await new IndividualTripStore(identity.store,identity.config,config,identity.clock).read(actor,async tx=>{
    const current=await freshActor(tx,actor,identity.clock.now());
    if(current.role!=='practitioner'||current.id!==config.ownerAccountId||current.workspaceId!==config.workspaceId||!current.emailVerifiedAt
        ||!await one(tx,"SELECT id FROM ls_identity.people WHERE workspace_id=$1 AND id=$2 AND kind='adult'",[config.workspaceId,current.personId]))throw new AppError('FORBIDDEN');
  });
  return true;
});

/** Return a trip destination only for generic or obsolete demo entries.
 * Entity/detail links keep their independent native authorization. */
export function fishingOwnerEntryDestination(locale:Locale,requested:string|null):string|null{
  const destination=`/${locale}/trips/owner`;
  if(requested===null)return destination;
  if(requested.length>2048||/[\\\u0000-\u001f\u007f]/.test(requested))return null;
  try{
    const url=new URL(requested,'https://workspace.invalid');
    if(url.origin!=='https://workspace.invalid'||url.hash||url.pathname.includes('%'))return null;
    const path=url.pathname.replace(/\/$/,'');
    if(path===`/${locale}`||path===`/${locale}/app`||path===`/${locale}/sample`)return destination;
    if(path.startsWith(`/${locale}/app/`)&&url.searchParams.get('mode')==='demo')return destination;
    if(path===`/${locale}/app/calendar`&&!isCaseId(url.searchParams.get('caseId'))&&!isCaseId(url.searchParams.get('taskId')))return destination;
  }catch{/* Malformed input grants no presentation selection. */}
  return null;
}
