import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
const mocks=vi.hoisted(()=>({headers:vi.fn(),identity:vi.fn(),actor:vi.fn(),fresh:vi.fn(),calendarSession:vi.fn()}));
vi.mock('next/headers',()=>({headers:mocks.headers}));
vi.mock('next/navigation',()=>({redirect:(path:string)=>{throw Error('ROUTE:'+path);},notFound:()=>{throw Error('NOT_FOUND');}}));
vi.mock('../../src/features/calendar/page-session.ts',()=>({calendarPageSession:mocks.calendarSession}));
vi.mock('../../src/features/identity/runtime.ts',()=>({identityRuntime:mocks.identity}));
vi.mock('../../src/features/identity/data.ts',async original=>({...await original<object>(),freshActor:mocks.fresh}));
import {fishingOwnerWorkspace,fishingOwnerEntryDestination} from '../../src/features/integration/fishing-owner-routing.ts';
import {IndividualTripStore} from '../../src/features/individual-trips/store.ts';
import {parseIdentityConfig} from '../../src/features/identity/config.ts';
import {AppError} from '../../src/lib/errors.ts';
import {SESSION_COOKIE} from '../../src/lib/security/session.ts';
import {asId} from '../../src/lib/ids.ts';
import {initialTripState} from '../../src/features/individual-trips/engine.ts';
import type {Actor} from '../../src/features/identity/types.ts';
import LocaleIndex from '../../src/app/[locale]/page.tsx';
import LoginPage from '../../src/app/[locale]/login/page.tsx';
import CalendarPage from '../../src/app/[locale]/app/calendar/page.tsx';

const workspace='11111111-1111-4111-8111-111111111111',account='22222222-2222-4222-8222-222222222222',other='33333333-3333-4333-8333-333333333333';
const token='a'.repeat(43),clock={now:()=>new Date('2030-01-01')};
const config=parseIdentityConfig({LS_IDENTITY_ENABLED:'true',LS_APP_ORIGIN:'https://fishing.example.invalid',LS_IDENTITY_WORKSPACE_ID:workspace,
  LS_IDENTITY_DATA_KEYS:JSON.stringify({synthetic:Buffer.alloc(32,1).toString('base64url')}),LS_IDENTITY_ACTIVE_KEY_ID:'synthetic',
  LS_IDENTITY_CSRF_KEY:Buffer.alloc(32,2).toString('base64url'),LS_IDENTITY_LOOKUP_KEY:Buffer.alloc(32,3).toString('base64url'),LS_IDENTITY_RATE_KEY:Buffer.alloc(32,4).toString('base64url')});
const actor:Actor={id:asId(account,'account'),workspaceId:asId(workspace,'workspace'),personId:asId(account,'person'),role:'practitioner',state:'active',locale:'en',sessionDigest:'e'.repeat(64),expiresAt:Date.parse('2031-01-01')};
beforeEach(()=>{
  vi.stubEnv('LS_INDIVIDUAL_TRIPS_ENABLED','true');vi.stubEnv('LS_INDIVIDUAL_TRIPS_WORKSPACE_ID',workspace);
  vi.stubEnv('LS_INDIVIDUAL_TRIPS_OWNER_ACCOUNT_ID',account);vi.stubEnv('LS_PROVIDER_INDEX_OWNER_ACCOUNT_ID',account);
  mocks.headers.mockResolvedValue(new Headers({cookie:`${SESSION_COOKIE}=${token}`}));
  mocks.actor.mockResolvedValue(actor);
  mocks.identity.mockResolvedValue({config,store:{},clock,services:{sessions:{actor:mocks.actor}}});
  mocks.calendarSession.mockResolvedValue({role:'practitioner',locale:'en'});
});
describe('mounted ordinary entry functions',()=>{
  for(const locale of ['en','he'] as const){
    it(`${locale}: owner locale/sign-in/calendar entries reach trips before the retired calendar reads`,async()=>{
      vi.spyOn(IndividualTripStore.prototype,'read').mockResolvedValue(initialTripState());
      await expect(LocaleIndex({params:Promise.resolve({locale})})).rejects.toThrow(`ROUTE:/${locale}/trips/owner`);
      await expect(LoginPage({params:Promise.resolve({locale}),searchParams:Promise.resolve({})})).rejects.toThrow(`ROUTE:/${locale}/trips/owner`);
      await expect(CalendarPage({params:Promise.resolve({locale}),searchParams:Promise.resolve({mode:'demo'})})).rejects.toThrow(`ROUTE:/${locale}/trips/owner`);
      expect(mocks.calendarSession).not.toHaveBeenCalled();
    });
    it(`${locale}: explicit authorized case calendar is retained without a demo selector`,async()=>{
      vi.spyOn(IndividualTripStore.prototype,'read').mockResolvedValue(initialTripState());
      const page=await CalendarPage({params:Promise.resolve({locale}),searchParams:Promise.resolve({caseId:account,context:'client'})});
      expect(page.props).toMatchObject({locale,initialCaseId:account,initialMode:'live',allowDemo:false,selectedClientContext:true});
      expect(mocks.calendarSession).toHaveBeenCalledWith('practitioner');
    });
    it(`${locale}: unrelated practitioners and auth token completion keep their ordinary flows`,async()=>{
      mocks.actor.mockResolvedValue({...actor,id:asId(other,'account')});
      const page=await CalendarPage({params:Promise.resolve({locale}),searchParams:Promise.resolve({})});
      expect(page.props).toMatchObject({allowDemo:true});
      await expect(LocaleIndex({params:Promise.resolve({locale})})).rejects.toThrow(`ROUTE:/${locale}/login`);
      mocks.actor.mockResolvedValue(actor);mocks.actor.mockClear();
      await LoginPage({params:Promise.resolve({locale}),searchParams:Promise.resolve({mode:'reset'})});
      expect(mocks.actor).not.toHaveBeenCalled();
    });
  }
});
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();vi.clearAllMocks();});
describe('exact native Fishing owner presentation selection',()=>{
  it('requires the native owner read after the real session lookup',async()=>{
    const read=vi.spyOn(IndividualTripStore.prototype,'read').mockResolvedValue(initialTripState());
    expect(await fishingOwnerWorkspace()).toBe(true);
    expect(mocks.actor).toHaveBeenCalledWith(token);expect(read).toHaveBeenCalledWith(actor,expect.any(Function));
  });
  it.each(['parent','adult_client','child'] as const)('does not select a %s even if its account matches configured owner',async(role)=>{
    mocks.actor.mockResolvedValue({...actor,role});const read=vi.spyOn(IndividualTripStore.prototype,'read');
    expect(await fishingOwnerWorkspace()).toBe(false);expect(read).not.toHaveBeenCalled();
  });
  it.each([{id:other},{workspaceId:other}])('preserves unrelated native practitioners %j',async(change)=>{
    mocks.actor.mockResolvedValue({...actor,...change});const read=vi.spyOn(IndividualTripStore.prototype,'read');
    expect(await fishingOwnerWorkspace()).toBe(false);expect(read).not.toHaveBeenCalled();
  });
  it('rejects missing, malformed and ambiguous cookies without trusting headers claiming owner',async()=>{
    for(const cookie of ['',`${SESSION_COOKIE}=bad`,`${SESSION_COOKIE}=${token}; ${SESSION_COOKIE}=${token}`]){
      mocks.headers.mockResolvedValue(new Headers({cookie,'x-ls-role':'practitioner','x-fishing-owner':'true'}));
      expect(await fishingOwnerWorkspace()).toBe(false);
    }
    expect(mocks.actor).not.toHaveBeenCalled();
  });
  it('keeps a revoked or expired session signed out',async()=>{
    mocks.actor.mockRejectedValue(new AppError('UNAUTHENTICATED'));
    expect(await fishingOwnerWorkspace()).toBe(false);
  });
  it('refuses a parent role reached between initial session lookup and final native owner check',async()=>{
    mocks.fresh.mockResolvedValue({...actor,role:'parent',emailVerifiedAt:clock.now()});
    vi.spyOn(IndividualTripStore.prototype,'read').mockImplementation(async(_,guard)=>{
      await guard!({query:vi.fn().mockResolvedValue([{id:actor.personId}])});return initialTripState();
    });
    await expect(fishingOwnerWorkspace()).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(mocks.fresh).toHaveBeenCalledWith(expect.anything(),actor,clock.now());
  });
  it.each(['UNAUTHENTICATED','FORBIDDEN','UNAVAILABLE'] as const)('cannot fall back to retired UI when the final native owner check fails: %s',async(code)=>{
    vi.spyOn(IndividualTripStore.prototype,'read').mockRejectedValue(new AppError(code));
    await expect(fishingOwnerWorkspace()).rejects.toMatchObject({code});
  });
  it('fails closed for conflicting exact owner bindings and leaves disabled trip installations alone',async()=>{
    vi.stubEnv('LS_PROVIDER_INDEX_OWNER_ACCOUNT_ID',other);
    await expect(fishingOwnerWorkspace()).rejects.toMatchObject({code:'UNAVAILABLE'});
    vi.stubEnv('LS_INDIVIDUAL_TRIPS_ENABLED','false');
    expect(await fishingOwnerWorkspace()).toBe(false);
  });
});
describe('bounded generic and obsolete-demo destinations',()=>{
  for(const locale of ['en','he'] as const){
    it(`${locale}: routes ordinary sign-in, general bookmarks and old demo entries`,()=>{
      for(const path of [null,`/${locale}`,`/${locale}/app`,`/${locale}/app/calendar`, `/${locale}/app/calendar?date=2030-01-01&view=week&mode=live`,
        `/${locale}/sample?page=calendar`,`/${locale}/app/calendar?mode=demo&caseId=${account}`,`/${locale}/app/clients?mode=demo`])
        expect(fishingOwnerEntryDestination(locale,path)).toBe(`/${locale}/trips/owner`);
    });
    it(`${locale}: preserves deliberate real entity, independent business and account destinations`,()=>{
      for(const path of [`/${locale}/app/calendar?caseId=${account}`,`/${locale}/app/calendar?taskId=${account}`,`/${locale}/app/settings/account`,
        `/${locale}/app/clients?inquiryId=${account}`,`/${locale}/app/cases/${account}/sessions`,`/${locale}/family/schedule`,`/${locale}/trips/owner`])
        expect(fishingOwnerEntryDestination(locale,path)).toBeNull();
    });
    it(`${locale}: does not promote arbitrary or cross-locale input into an owner route`,()=>{
      for(const path of ['https://attacker.invalid/en/app/calendar','//attacker.invalid/en/app/calendar',`/${locale}/app/calendar#private`,`/${locale}/app/%63alendar`,
        '/en\\app/calendar',`/${locale==='en'?'he':'en'}/app/calendar`, `/${locale}/app/calendar?caseId=${account}&mode=live`])
        expect(fishingOwnerEntryDestination(locale,path)).toBeNull();
    });
  }
});
