import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PgDialect} from 'drizzle-orm/pg-core';
import {bindStatement} from '../../src/features/identity/sql-binding.ts';
import type {IdentityStore} from '../../src/features/identity/store.ts';
import {IndividualTripStore} from '../../src/features/individual-trips/store.ts';
import {afterAll,beforeAll,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {tripDatabase} from '../fixtures/individual-trips-database.ts';
import {seal} from '../../src/features/identity/crypto.ts';
import {FISHING_SMS_VERSION} from '../../src/features/fishing-sms/contract.ts';
import {FishingSmsStore} from '../../src/features/fishing-sms/store.ts';
import type {FishingSmsInbound} from '../../src/features/fishing-sms/contract.ts';

let fixture:Awaited<ReturnType<typeof tripDatabase>>, store:FishingSmsStore;
const bridge='synthetic-sms', phone='+12025550101';
beforeAll(async()=>{
  fixture=await tripDatabase();
  await fixture.db.exec(await readFile(new URL('../../migrations/0156_ls_fishing_sms.sql',import.meta.url),'utf8'));
  // Exercise the production parameter binder on a disposable PostgreSQL engine.
  const dialect=new PgDialect();
  const database:IdentityStore={transaction:task=>fixture.store.transaction(tx=>task({
    query:<T extends object>(statement:string,values:readonly unknown[]=[])=>{
      const bound=dialect.sqlToQuery(bindStatement(statement,values));
      return tx.query<T>(bound.sql,bound.params);
    },
  }))};
  store=new FishingSmsStore(new IndividualTripStore(database,fixture.config,fixture.tripConfig,fixture.clock));
});
afterAll(async()=>{await fixture?.db.close();});
function event(text:string,number=phone,overrides:Partial<FishingSmsInbound>={}):FishingSmsInbound {
  return {accountId:bridge,chatId:'direct-'+number,phone:number,eventId:randomUUID(),text,occurredAt:fixture.clock.now().toISOString(),...overrides};
}
it('accepts only the opt-in keyword from new direct senders; manual replies are never collected or sent',async()=>{
  const number='+12025550102', manual={manualOnly:true};
  for(const input of ['hello','START','STOP','HELP'])expect(await store.ingest(event(input,number),manual)).toEqual({replyId:null,active:false});
  expect((await store.list(fixture.owner.actor)).leads.some(l=>l.phone===number)).toBe(false);
  for(const input of ['fishing','YES','private unrelated text'])expect(await store.ingest(event(input,number),manual)).toEqual({replyId:null,active:false});
  const lead=(await store.list(fixture.owner.actor)).leads.find(l=>l.phone===number);
  expect(lead).toMatchObject({phase:'manual',name:null,adultConfirmed:false,canReply:false});
  expect((await store.activeChats(bridge)).chats.some(l=>l.phone===number)).toBe(false);
  expect(await store.ingest(event('STOP',number),manual)).toEqual({replyId:null,active:false});
  expect((await store.list(fixture.owner.actor)).leads.find(l=>l.phone===number)?.stopped).toBe(true);
});
it('saves one encrypted adult inquiry, supersedes earlier prompts, and reserves only once for its own account',async()=>{
  const first=event(' Fishing '), initial=await store.ingest(first);
  expect(initial.active).toBe(true);
  expect(await store.ingest(first)).toEqual(initial);
  await expect(store.ingest({...first,text:'edited'})).rejects.toThrow('CONFLICT');
  expect((await store.activeChats(bridge)).chats).toContainEqual({accountId:bridge,chatId:first.chatId,phone});
  expect((await store.activeChats('some-other-account')).chats).toEqual([]);
  expect(await store.ingest(event('YES',phone,{chatId:'another direct chat'}))).toEqual({replyId:null,active:false});
  const begin=await store.ingest(event('YES'));
  expect(await store.reserveReply(initial.replyId!,bridge)).toBeNull();
  expect(await store.reserveReply(begin.replyId!,'some-other-account')).toBeNull();
  expect(await store.reserveReply(begin.replyId!,bridge)).toMatchObject({accountId:bridge,chatId:first.chatId,phone,text:expect.stringContaining('name')});
  expect(await store.reserveReply(begin.replyId!,bridge)).toBeNull();
  await expect(store.finishReply(begin.replyId!,'unknown','some-other-account')).rejects.toThrow('CONFLICT');
  await store.finishReply(begin.replyId!,'unknown',bridge);
  await expect(store.finishReply(begin.replyId!,'accepted',bridge)).rejects.toThrow('CONFLICT');
  expect(await store.ingest(event('stale name',phone,{occurredAt:new Date(fixture.clock.now().getTime()-10000).toISOString()}))).toEqual({replyId:null,active:true});
  await store.ingest(event('Synthetic Adult'));
  await store.ingest(event('Fixture Harbor'));
  const dates=event('Dec 13 or later');
  const finished=await store.ingest(dates);
  expect(finished.active).toBe(false);
  expect(await store.reserveReply(finished.replyId!,bridge)).toMatchObject({text:expect.stringContaining('No seat or payment')});
  await store.finishReply(finished.replyId!,'accepted',bridge);
  await store.finishReply(finished.replyId!,'accepted',bridge);
  expect(await store.ingest(dates)).toEqual({replyId:null,active:false});
  expect(await store.ingest(first)).toEqual({replyId:null,active:false});
  expect(await store.ingest(event('a private unrelated conversation'))).toEqual({replyId:null,active:false});
  expect((await store.activeChats(bridge)).chats.some(l=>l.phone===phone)).toBe(false);
  expect((await store.list(fixture.owner.actor)).leads.find(l=>l.phone===phone)).toMatchObject({
    name:'Synthetic Adult',area:'Fixture Harbor',dates:'Dec 13 or later',phase:'complete',adultConfirmed:true,canReply:true,stopped:false,
  });
  expect(await store.replyablePhones(fixture.owner.actor,[phone,'+12025550102'])).toEqual(new Set([phone]));
  const rows=await fixture.db.query('SELECT * FROM ls_individual_trips.sms_inquiries');
  const receipts=await fixture.db.query('SELECT * FROM ls_individual_trips.sms_receipts');
  for(const raw of [phone,first.chatId,first.eventId,bridge,'Fixture Harbor','Synthetic Adult','private unrelated','Dec 13'])
    expect(JSON.stringify([rows.rows,receipts.rows])).not.toContain(raw);
  expect((await fixture.db.query('SELECT * FROM ls_individual_trips.pending_intakes')).rows).toEqual([]);
  expect((await fixture.db.query('SELECT * FROM ls_individual_trips.memberships')).rows).toEqual([]);
});
it('honors an out-of-order STOP, suppresses reserved prompts before release, and only reopens on explicit interest',async()=>{
  const number='+12025550103', first=await store.ingest(event('FISHING',number));
  await store.ingest(event('STOPALL',number,{occurredAt:new Date(fixture.clock.now().getTime()-20000).toISOString()}));
  for(const raw of ['YES','FISHING','HELP'])expect(await store.ingest(event(raw,number))).toEqual({replyId:null,active:false});
  expect(await store.reserveReply(first.replyId!,bridge)).toBeNull();
  expect((await store.activeChats(bridge)).chats.some(l=>l.phone===number)).toBe(false);
  expect((await store.ingest(event('START',number))).active).toBe(false);
  expect((await store.ingest(event('unrelated',number))).replyId).toBeNull();
  expect((await store.ingest(event('FISHING',number))).active).toBe(true);
  const decline=await store.ingest(event('NO',number));
  expect(decline.active).toBe(false);
  expect(await store.canReplyToPhone(fixture.owner.actor,number)).toBe(false);
});
it('pauses at HELP, preserves a previous-format inquiry, and shows the owner a request for a personal reply',async()=>{
  const number='+12025550106', lead=async()=> (await store.list(fixture.owner.actor)).leads.find(l=>l.phone===number);
  expect(await store.ingest(event('HELP',number))).toEqual({replyId:null,active:false});
  expect(await lead()).toBeUndefined();
  const first=await store.ingest(event('FISHING',number));
  expect((await store.reserveReply(first.replyId!,bridge))?.text).toContain('HELP for the owner');
  await store.ingest(event('YES',number));
  await store.ingest(event('Synthetic Contact',number));
  const current=await lead();
  const previous={phase:'area',adultConfirmed:true,name:'Synthetic Contact',area:null,dates:null,stopped:false,resumeRequired:false};
  const aad=[FISHING_SMS_VERSION,fixture.workspace,current!.id,'progress'].join('/');
  await fixture.db.query('UPDATE ls_individual_trips.sms_inquiries SET progress_ciphertext=$1 WHERE id=$2',[
    seal(JSON.stringify(previous),aad,fixture.config.keyring),current!.id,
  ]);
  expect((await lead())?.needsOwner).toBe(false);
  const request=event('HELP',number), help=await store.ingest(request);
  expect(help.active).toBe(false);
  expect(await store.ingest(request)).toEqual(help);
  expect(await store.ingest(event('HELP',number))).toEqual({replyId:null,active:false});
  expect((await store.reserveReply(help.replyId!,bridge))?.text).toMatch(/personal reply.*owner.*FISHING.*STOP/);
  expect(await lead()).toMatchObject({phase:'area',needsOwner:true,adultConfirmed:true,canReply:false});
  expect((await store.activeChats(bridge)).chats.some(c=>c.phone===number)).toBe(false);
  expect(await store.ingest(event('unrelated personal conversation',number))).toEqual({replyId:null,active:false});
  expect((await lead())?.area).toBeNull();
  const resumed=await store.ingest(event('FISHING',number));
  expect(resumed.active).toBe(true);
  expect((await store.reserveReply(resumed.replyId!,bridge))?.text).toContain('pickup area');
  expect(await lead()).toMatchObject({needsOwner:false,name:'Synthetic Contact'});
  await store.ingest(event('Harbor',number));
  await store.ingest(event('DONE',number));
  const completeHelp=await store.ingest(event('HELP',number));
  expect(await lead()).toMatchObject({phase:'complete',needsOwner:true,area:'Harbor',canReply:true});
  await store.ingest(event('STOP',number));
  expect(await store.reserveReply(completeHelp.replyId!,bridge)).toBeNull();
  expect(await lead()).toMatchObject({stopped:true,needsOwner:false,canReply:false});
  expect(await store.ingest(event('HELP',number))).toEqual({replyId:null,active:false});
  await store.ingest(event('START',number));
  expect(await store.ingest(event('HELP',number))).toEqual({replyId:null,active:false});
});
it('keeps human help separate from adult consent, declined inquiries and manual-only intake',async()=>{
  const number='+12025550107', lead=async()=> (await store.list(fixture.owner.actor)).leads.find(l=>l.phone===number);
  await store.ingest(event('FISHING',number));
  expect((await store.ingest(event('HELP',number))).active).toBe(false);
  expect(await lead()).toMatchObject({phase:'adult',needsOwner:true,adultConfirmed:false,canReply:false});
  await store.ingest(event('FISHING',number));
  await store.ingest(event('NO',number));
  expect(await store.ingest(event('HELP',number))).toEqual({replyId:null,active:false});
  expect(await lead()).toMatchObject({phase:'declined',needsOwner:false,canReply:false});
  const manual='+12025550108', options={manualOnly:true};
  await store.ingest(event('FISHING',manual),options);
  for(const text of ['HELP','will you speak to me?','FISHING'])
    expect(await store.ingest(event(text,manual),options)).toEqual({replyId:null,active:false});
  expect((await store.list(fixture.owner.actor)).leads.find(l=>l.phone===manual)).toMatchObject({phase:'manual',needsOwner:true,canReply:false});
});
it('limits idle collections, retains partial progress, and requires an active verified configured owner',async()=>{
  const number='+12025550104', first=await store.ingest(event('FISHING',number));
  const previous=fixture.time.now;
  try {
    fixture.time.now=new Date(previous.getTime()+86400001);
    expect((await store.activeChats(bridge)).chats.some(l=>l.phone===number)).toBe(false);
    expect(await store.reserveReply(first.replyId!,bridge)).toBeNull();
    expect(await store.ingest(event('YES',number))).toEqual({replyId:null,active:false});
    expect((await store.ingest(event('FISHING',number))).active).toBe(true);
  } finally {fixture.time.now=previous;}
  await expect(store.list(fixture.parent.actor)).rejects.toThrow();
  const forged={...fixture.parent.actor,role:'practitioner' as const};
  await expect(store.replyablePhones(forged,[phone])).rejects.toThrow();
  await fixture.db.query("UPDATE ls_identity.accounts SET state='revoked' WHERE id=$1",[fixture.owner.actor.id]);
  try {await expect(store.ingest(event('FISHING','+12025550105'))).rejects.toThrow('UNAVAILABLE');}
  finally {await fixture.db.query("UPDATE ls_identity.accounts SET state='active' WHERE id=$1",[fixture.owner.actor.id]);}
});
it('returns every accessible page once and refuses an ambiguous phone label across two bridge accounts',async()=>{
  const accountId='synthetic-page';
  for(let i=0;i<51;i++)await store.ingest(event('FISHING','+12025552'+String(i).padStart(3,'0'),{accountId}));
  const active=await store.activeChats(accountId), owner=await store.list(fixture.owner.actor);
  expect(active.chats).toHaveLength(50);
  expect(owner.leads).toHaveLength(50);
  const last=await store.activeChats(accountId,active.nextCursor!);
  expect(last.chats).toHaveLength(1);expect(last.nextCursor).toBeNull();
  const rest=await store.list(fixture.owner.actor,owner.nextCursor!);
  expect(rest.leads.length).toBeGreaterThan(0);
  expect(new Set([...owner.leads,...rest.leads].map(l=>l.id)).size).toBe(owner.leads.length+rest.leads.length);
  expect((await store.canReplyToPhone(fixture.owner.actor,phone))).toBe(true);
  await store.ingest(event('FISHING',phone,{accountId:'another-account'}));
  expect(await store.canReplyToPhone(fixture.owner.actor,phone)).toBe(false);
});
