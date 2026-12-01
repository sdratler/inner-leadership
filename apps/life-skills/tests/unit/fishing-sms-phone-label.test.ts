import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
import type {Actor} from '../../src/features/identity/types.ts';
import {FishingSmsPhoneLabel} from '../../src/features/fishing-sms/phone-label.tsx';
import {fishingSmsLabelAction,fishingSmsGoogleCsv,fishingSmsContactGroupOwner,runFishingSmsLabelAction} from '../../src/features/fishing-sms/phone-label-server.ts';
import type {FishingSmsLead} from '../../src/features/fishing-sms/contract.ts';
import type {GoogleContact,GoogleContactsClient} from '../../src/features/contact-ops/server/google-contacts.ts';
import {FISHING_SMS_LABEL} from '../../src/features/fishing-sms/config.ts';
vi.mock('server-only',()=>({}));

const actor={} as Actor, contactId='00000000-0000-4100-8100-000000000001';
const phone='+12025550100',cursor='00000000-0000-4100-8100-000000000002';
function lead(overrides: Partial<FishingSmsLead>={}): FishingSmsLead {
  return {id:contactId,phone,name:'Synthetic',adultConfirmed:true,phase:'complete',area:null,dates:null,needsOwner:false,stopped:false,canReply:true,
    createdAt:'2026-12-01', updatedAt:'2026-12-01',...overrides};
}
function setup(leads=[lead()]) {
  return {list:vi.fn().mockResolvedValue({leads,nextCursor:null}),canReplyToPhone:vi.fn().mockResolvedValue(true),
    replyablePhones:vi.fn().mockResolvedValue(new Set([phone]))};
}
const googlePerson:GoogleContact={resourceName:'people/synthetic',etag:'1',names:[],memberships:[],phoneNumbers:[{value:phone}]};
function projection(state:'existing'|'absence_unverified'|'ambiguous'='existing') {
  const response={state,contacts:state==='existing'?[googlePerson]:[]};
  return {group:'contactGroups/synthetic',client:{
    findByPhone:vi.fn<GoogleContactsClient['findByPhone']>().mockResolvedValue(response),
    labelExisting:vi.fn<GoogleContactsClient['labelExisting']>().mockImplementation(async (_group,resourceName,_phone,check)=>{
      await check?.();
      return {state:'applied',resourceName,displayNameConflict:false,replayed:false};
    })}};
}

it('requires the dedicated account, user group and explicit opt-in, and rejects client-chosen group and phone values',()=>{
  const env={LS_FISHING_SMS_CONTACTS_ENABLED:'true',LS_FISHING_SMS_CONTACTS_GROUP:'contactGroups/synthetic',
    LS_FISHING_SMS_CONTACTS_OWNER_EMAIL:'owner@example.invalid',LS_FISHING_SMS_CONTACTS_OWNER_SUBJECT:'123456789012345',
    LS_FISHING_SMS_CONTACTS_CLIENT_ID:'synthetic',LS_FISHING_SMS_CONTACTS_CLIENT_SECRET:'synthetic',LS_FISHING_SMS_CONTACTS_REFRESH_TOKEN:'synthetic'};
  expect(fishingSmsContactGroupOwner(env)).toBe('owner@example.invalid');
  for (const k of Object.keys(env)) expect(fishingSmsContactGroupOwner({...env,[k]:undefined})).toBeNull();
  expect(fishingSmsContactGroupOwner({...env,LS_FISHING_SMS_CONTACTS_REFRESH_TOKEN:undefined,LS_CONTACTS_GOOGLE_REFRESH_TOKEN:'legacy'})).toBeNull();
  expect(fishingSmsLabelAction.safeParse({action:'label',phone,contactId}).success).toBe(false);
  expect(fishingSmsLabelAction.safeParse({action:'label',group:'contactGroups/other',contactId}).success).toBe(false);
  expect(fishingSmsLabelAction.safeParse({action:'label'}).success).toBe(false);
});

it('exports the supported Google Contacts template in UTF-8, quotes names and neutralizes spreadsheet formulas',()=>{
  const csv=fishingSmsGoogleCsv([{phone,name:' Test, "Example" '},{phone,name:'\r\n＝1+1'},{phone,name:null}]);
  expect(csv).toBe('\ufeffFirst Name,Phone 1 - Label,Phone 1 - Value,Labels\r\n'+
    '"Test, ""Example""",Mobile,'+phone+','+FISHING_SMS_LABEL+'\r\n'+
    '"\'＝1+1",Mobile,'+phone+','+FISHING_SMS_LABEL+'\r\n'+
    '"",Mobile,'+phone+','+FISHING_SMS_LABEL+'\r\n');
  expect(()=>fishingSmsGoogleCsv([{phone:'+1234\n=123',name:'x'}])).toThrow();
});

it('exports only current eligible contacts on the requested private page, and excludes consent revoked after list render',async()=>{
  const oldPhone='+12025550101', stoppedPhone='+12025550102',store=setup([lead(),lead({id:'older',phone:oldPhone}),
    lead({id:'stopped',phone:stoppedPhone,stopped:true,canReply:false})]);
  const r=await runFishingSmsLabelAction(store,actor,{action:'export',cursor},null);
  expect(store.list).toHaveBeenCalledExactlyOnceWith(actor,cursor);
  expect(store.replyablePhones).toHaveBeenCalledExactlyOnceWith(actor,[phone,oldPhone]);
  expect(r).toEqual({kind:'csv',csv:fishingSmsGoogleCsv([{name:'Synthetic',phone}])});
  store.replyablePhones.mockResolvedValue(new Set());
  await expect(runFishingSmsLabelAction(store,actor,{action:'export',contactId},null)).rejects.toThrow('CONFLICT');
});

it('requires a selected currently eligible lead on this page before executing an address-book lookup',async()=>{
  const provider=projection(),store=setup();
  await expect(runFishingSmsLabelAction(store,actor,{action:'label',contactId:cursor},provider)).rejects.toThrow('CONFLICT');
  store.canReplyToPhone.mockResolvedValue(false);
  await expect(runFishingSmsLabelAction(store,actor,{action:'label',contactId},provider)).rejects.toThrow('CONFLICT');
  await expect(runFishingSmsLabelAction(store,actor,{action:'label',contactId},null)).rejects.toThrow('UNAVAILABLE');
  expect(provider.client.findByPhone).not.toHaveBeenCalled();
});

it.each(['ambiguous','absence_unverified'] as const)('keeps %s explicit without creating or labeling contacts',async state=>{
  const provider=projection(state);
  await expect(runFishingSmsLabelAction(setup(),actor,{action:'label',contactId},provider)).resolves.toEqual({kind:'status',status:state});
  expect(provider.client.labelExisting).not.toHaveBeenCalled();
});

it('rechecks for STOP after the Google lookup and before applying the label',async()=>{
  const store=setup(),provider=projection();store.canReplyToPhone.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(runFishingSmsLabelAction(store,actor,{action:'label',contactId},provider)).rejects.toThrow('CONFLICT');
  expect(store.canReplyToPhone.mock.calls).toEqual([[actor,phone],[actor,phone]]);
  await expect(runFishingSmsLabelAction(store,actor,{action:'label',contactId},provider)).resolves.toEqual({kind:'status',status:'labeled'});
  expect(provider.client.labelExisting).toHaveBeenCalledWith(provider.group,'people/synthetic',phone,expect.any(Function));
  provider.client.labelExisting.mockResolvedValue({state:'applied',resourceName:'people/synthetic',displayNameConflict:false,replayed:true});
  await expect(runFishingSmsLabelAction(store,actor,{action:'label',contactId},provider)).resolves.toEqual({kind:'status',status:'already_labeled'});
});

it.each(['en','he'] as const)('renders CSV for %s and exposes no direct-label action when the phone account is unconfigured',locale=>{
  const props={locale,contacts:[lead()],accountEmail:null};
  const html=renderToStaticMarkup(createElement(FishingSmsPhoneLabel,props));
  expect(html).toContain('CSV');expect(html).toContain(FISHING_SMS_LABEL);expect(html).toContain('role="status"');
  expect(html.match(/<button /g)).toHaveLength(1);
  const connected=renderToStaticMarkup(createElement(FishingSmsPhoneLabel,{...props,accountEmail:'owner@example.invalid'}));
  expect(connected.match(/<button /g)).toHaveLength(2);
  expect(connected).toContain('owner@example.invalid');
  expect(renderToStaticMarkup(createElement(FishingSmsPhoneLabel,{...props,contacts:[]}))).toBe('');
});
