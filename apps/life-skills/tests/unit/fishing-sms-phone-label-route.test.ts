import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {POST} from '../../src/app/api/individual-trips/sms-contacts/route.ts';
import {individualTripsRuntime} from '../../src/features/individual-trips/runtime.ts';
import {FishingSmsStore} from '../../src/features/fishing-sms/store.ts';
import {AppError} from '../../src/lib/errors.ts';
vi.mock('server-only',()=>({}));
vi.mock('../../src/features/individual-trips/runtime.ts',()=>({individualTripsRuntime:vi.fn()}));

const origin='https://example.invalid',token='t'.repeat(43),csrf='s'.repeat(43),phone='+12025550100';
const owner={id:'synthetic-owner',workspaceId:'fishing',role:'practitioner'};
const actor=vi.fn(), limits={consume:vi.fn()};
const runtime={identity:{config:{enabled:true,origin,rateLimitKey:'r'.repeat(43)},services:{sessions:{actor,csrf:()=>csrf},limits}},
  config:{workspaceId:'fishing',ownerAccountId:'synthetic-owner'},trips:{}};
function req(headers:Record<string,string>={},body:unknown={action:'export'}) {
  return new Request('https://private.invalid/api/individual-trips/sms-contacts',{method:'POST',body:JSON.stringify(body),headers:{
    origin,'x-forwarded-host':'example.invalid','x-forwarded-proto':'https',cookie:'__Host-ls-session='+token,'x-csrf-token':csrf,
    'content-type':'application/json',...headers}});
}
beforeEach(()=>{
  vi.stubEnv('LS_APP_ORIGIN',origin);
  vi.stubEnv('LS_FISHING_SMS_OWNER_ENABLED','true');
  vi.mocked(individualTripsRuntime).mockClear();
  vi.mocked(individualTripsRuntime).mockResolvedValue(runtime as unknown as Awaited<ReturnType<typeof individualTripsRuntime>>);
  actor.mockReset().mockResolvedValue(owner);limits.consume.mockReset().mockResolvedValue({count:1,retryAfterMs:0});
  vi.spyOn(FishingSmsStore.prototype,'list').mockResolvedValue({nextCursor:null,leads:[{
    id:'00000000-0000-4100-8100-000000000001',phone,name:'Synthetic contact',phase:'complete',adultConfirmed:true,
    area:null,dates:null,needsOwner:false,stopped:false,canReply:true,createdAt:'',updatedAt:''}]});
  vi.spyOn(FishingSmsStore.prototype,'replyablePhones').mockResolvedValue(new Set([phone]));
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

it.each([
  ['cookie','',401],['x-csrf-token','bad',403],['origin','https://other.invalid',403],
  ['sec-fetch-site','cross-site',403],['x-forwarded-host','other.invalid',503],
] as const)('denies %s before reading the selected leads',async(key,value,status)=>{
  expect((await POST(req({[key]:value}))).status).toBe(status);
  expect(FishingSmsStore.prototype.list).not.toHaveBeenCalled();
});
it('hides disabled SMS owner exports before opening any database or provider',async()=>{
  vi.stubEnv('LS_FISHING_SMS_OWNER_ENABLED','false');
  vi.stubEnv('LS_FISHING_SMS_ENABLED','false');
  expect((await POST(req())).status).toBe(404);
  expect(individualTripsRuntime).not.toHaveBeenCalled();
  expect(FishingSmsStore.prototype.list).not.toHaveBeenCalled();
});
it.each([{...owner,role:'parent'},{...owner,id:'other'},{...owner,workspaceId:'other'}])('requires the exact Fishing owner',async principal=>{
  actor.mockResolvedValue(principal);expect((await POST(req())).status).toBe(404);
  expect(FishingSmsStore.prototype.list).not.toHaveBeenCalled();
});
it('denies expired/revoked sessions and device/account IDs from the client',async()=>{
  actor.mockRejectedValueOnce(new AppError('UNAUTHENTICATED'));
  expect((await POST(req())).status).toBe(401);
  expect((await POST(req({}, {action:'export',phone}))).status).toBe(400);
  expect(FishingSmsStore.prototype.list).not.toHaveBeenCalled();
});
it('serves a private non-cacheable attachment only after owner scope, CSRF and the current record recheck',async()=>{
  const response=await POST(req());
  expect(response.status).toBe(200);expect(response.headers.get('content-type')).toContain('text/csv');
  expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
  expect(response.headers.get('cache-control')).toContain('no-store');expect(await response.text()).toContain('Fishing Academy – SMS');
  expect(FishingSmsStore.prototype.list).toHaveBeenCalledExactlyOnceWith(owner,undefined);
  expect(FishingSmsStore.prototype.replyablePhones).toHaveBeenCalledExactlyOnceWith(owner,[phone]);
});
