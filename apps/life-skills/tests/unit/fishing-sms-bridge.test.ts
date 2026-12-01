import {createHash} from 'node:crypto';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('server-only', () => ({}));
const store = vi.hoisted(()=>({
  ingest:vi.fn(), activeChats:vi.fn(), reserveReply:vi.fn(), finishReply:vi.fn(),
}));
vi.mock('../../src/features/fishing-sms/store.ts',()=>({FishingSmsStore:class {constructor(){return store;}}}));
vi.mock('../../src/features/individual-trips/runtime.ts',()=>({individualTripsRuntime:async()=>({trips:{}})}));

import {POST} from '../../src/app/api/individual-trips/sms-bridge/route.ts';
import {publishedFishingSmsNumber} from '../../src/features/fishing-sms/config.ts';

const origin = 'https://life-skills.bneineviimacademy.org';
const token = 'A'.repeat(43);
const account = 'synthetic-sms-account';
const line = '+12025550133';
const replyId = '17c33a76-a520-457b-96f4-64a239a6d2b7';
function post(payload:unknown, overrides:Record<string,string>={}) {
  return POST(new Request(origin+'/api/individual-trips/sms-bridge',{method:'POST',headers:{
    authorization:'Bearer '+token, 'x-fishing-sms-account':account, 'x-fishing-sms-line':line,
    'x-fishing-sms-mode':'google-messages', 'x-forwarded-host':new URL(origin).host,
    'x-forwarded-proto':'https', 'content-type':'application/json', ...overrides,
  },body:JSON.stringify(payload)}));
}
describe('Fishing SMS service and public line binding',()=>{
  beforeEach(()=>{
    vi.stubEnv('LS_APP_ORIGIN',origin);
    vi.stubEnv('LS_FISHING_SMS_ENABLED','true');
    vi.stubEnv('LS_FISHING_SMS_ACCOUNT_ID',account);
    vi.stubEnv('LS_FISHING_SMS_PHONE',line);
    vi.stubEnv('LS_FISHING_SMS_MODE','google-messages');
    vi.stubEnv('LS_FISHING_SMS_BRIDGE_SHA256',createHash('sha256').update(token).digest('hex'));
  });
  afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
  it('only advertises the independently verified current connection',()=>{
    expect(publishedFishingSmsNumber()).toBeUndefined();
    vi.stubEnv('LS_FISHING_SMS_FORM_PUBLISHED','true');
    vi.stubEnv('LS_FISHING_SMS_VERIFIED_PHONE',line);
    vi.stubEnv('LS_FISHING_SMS_VERIFIED_ACCOUNT',account);
    expect(publishedFishingSmsNumber()).toBe(line);
    vi.stubEnv('LS_FISHING_SMS_ACCOUNT_ID','replacement');
    expect(publishedFishingSmsNumber()).toBeUndefined();
  });
  it('checks the client grant, exact account, line and mode before a native operation',async()=>{
    const op={action:'reserve',replyId};
    expect((await post(op,{authorization:''})).status).toBe(401);
    expect((await post(op,{'x-fishing-sms-account':'other'})).status).toBe(403);
    expect((await post(op,{'x-fishing-sms-line':'+12025550111'})).status).toBe(403);
    expect((await post(op,{'x-fishing-sms-mode':'google-voice-manual'})).status).toBe(403);
    expect((await post(op,{cookie:'sample=true'})).status).toBe(403);
    expect(store.reserveReply).not.toHaveBeenCalled();
  });
  it('does not expose replies in manual Google Voice mode',async()=>{
    vi.stubEnv('LS_FISHING_SMS_MODE','google-voice-manual');
    expect((await post({action:'reserve',replyId},{'x-fishing-sms-mode':'google-voice-manual'})).status).toBe(403);
    expect(store.reserveReply).not.toHaveBeenCalled();
  });
  it('binds each accepted event to the receiving account, rejects a self-loop and returns only the result',async()=>{
    const event={accountId:account,chatId:'one',eventId:'one',phone:'+12025550188',text:'FISHING',occurredAt:'2026-12-01T15:00:00Z'};
    expect((await post({action:'ingest',event:{...event,accountId:'other'}})).status).toBe(403);
    expect((await post({action:'ingest',event:{...event,phone:line}})).status).toBe(403);
    store.ingest.mockResolvedValue({active:true,replyId});
    const r=await post({action:'ingest',event});
    expect(r.status).toBe(200); expect(r.headers.get('cache-control')).toContain('no-store');
    expect((await r.json()).data).toEqual({active:true,replyId});
    expect(store.ingest).toHaveBeenCalledTimes(1);
  });
});
