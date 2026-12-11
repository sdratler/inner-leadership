import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { opaqueToken, tokenDigest } from '../../src/features/identity/crypto.ts';
import { SundayKeysInterestService } from '../../src/features/individual-trips/interest-service.ts';
import type { SundayKeysInterestInput } from '../../src/features/individual-trips/interest-input.ts';
import { keysGeneralPlan } from '../fixtures/sunday-keys-plan.ts';
import { tripDatabase } from '../fixtures/individual-trips-database.ts';

vi.mock('server-only', () => ({}));
let fixture: Awaited<ReturnType<typeof tripDatabase>>;
beforeAll(async () => {
  fixture = await tripDatabase();
  await fixture.db.exec(await readFile(new URL('../../migrations/0157_ls_fishing_interests.sql', import.meta.url), 'utf8'));
});
afterAll(async () => { await fixture?.db.close(); });
function inquiry(): SundayKeysInterestInput {
  return { ...keysGeneralPlan, operationId:randomUUID(), product:'keys_sunday', locale:'en', adultEmail:randomUUID()+'@example.invalid',
    consent:{reply:true,version:'interest-reply-v1'}, pickupArea:'boca' };
}

it('retains an encrypted non-booking inquiry and access task when no mail can be dispatched, across a fresh owner session', async () => {
  const {db,store,config,clock,owner,parent,tripConfig} = fixture;
  const input=inquiry(), callback=vi.fn(() => { throw Error('synthetic mail scheduler unavailable'); });
  const service=new SundayKeysInterestService(store,config,clock,callback);
  const identityCounts=async()=> (await db.query(`SELECT (SELECT count(*) FROM ls_identity.accounts) AS accounts,
    (SELECT count(*) FROM ls_individual_trips.memberships) AS memberships,
    (SELECT count(*) FROM ls_individual_trips.operations) AS operations,
    (SELECT count(*) FROM ls_identity.auth_mail_outbox) AS auth_mail`)).rows;
  const before=await identityCounts(), binding=opaqueToken();
  const responses=await Promise.all([service.save(input,binding), service.save(input,binding)]);
  expect(responses).toEqual(Array(2).fill({saved:true,booking:false,charge:false,access:'pending'}));
  expect(callback).toHaveBeenCalledExactlyOnceWith(input.operationId);
  expect(await identityCounts()).toEqual(before);
  await expect(service.save({...input,locale:'he'},binding)).rejects.toMatchObject({code:'CONFLICT'});
  const [stored]=(await db.query<{cells: string}>(`SELECT json_build_array(c,i,e,a,t)::text AS cells
    FROM ls_individual_trips.interest_contacts c JOIN ls_individual_trips.interests i
      ON i.workspace_id=c.workspace_id AND i.contact_id=c.id
    JOIN ls_individual_trips.interest_events e ON e.workspace_id=i.workspace_id AND e.interest_id=i.id
    JOIN ls_individual_trips.interest_access_requests a
      ON a.workspace_id=e.workspace_id AND a.operation_id=e.operation_id AND a.interest_id=e.interest_id
    JOIN ls_individual_trips.interest_return_tokens t ON t.workspace_id=a.workspace_id AND t.operation_id=a.operation_id
    WHERE a.operation_id=$1 AND a.state='pending'`,[input.operationId])).rows;
  expect(stored?.cells).toBeTruthy();
  for(const privateValue of [input.adultEmail,input.pickupArea!,binding]) expect(stored!.cells).not.toContain(privateValue);

  const newDigest=tokenDigest(opaqueToken());
  await db.query(`INSERT INTO ls_identity.sessions(token_digest,workspace_id,account_id,created_at,expires_at)
    VALUES($1,$2,$3,$4,$5)`,[newDigest,fixture.workspace,owner.actor.id,clock.now(),new Date(owner.actor.expiresAt)]);
  const fresh={...owner.actor,sessionDigest:newDigest};
  const reader=new SundayKeysInterestService(store,config,clock);
  const first=await reader.listOwner(fresh,tripConfig,undefined,'boca');
  expect(first.inquiries).toContainEqual(expect.objectContaining({email:input.adultEmail,requests:1,verified:0,pickupArea:'boca'}));
  expect((await reader.listOwner(fresh,tripConfig,undefined,'hollywood')).inquiries).toHaveLength(0);
  await expect(reader.listOwner(parent.actor,tripConfig)).rejects.toMatchObject({code:'NOT_FOUND'});
  await expect(reader.listOwner(fresh,{...tripConfig,ownerAccountId:parent.actor.id})).rejects.toMatchObject({code:'NOT_FOUND'});
  await expect(reader.listOwner({...parent.actor,role:'practitioner'},{...tripConfig,ownerAccountId:parent.actor.id})).rejects.toMatchObject({code:'NOT_FOUND'});
  await db.query('UPDATE ls_identity.sessions SET revoked_at=now() WHERE token_digest=$1',[newDigest]);
  await expect(reader.listOwner(fresh,tripConfig)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
});

it('retains each distinct request for a shared address, limits disclosure and preserves the original receipt',async()=>{
  const {store,config,clock,owner,tripConfig,db}=fixture, service=new SundayKeysInterestService(store,config,clock);
  const input=inquiry(), binding=opaqueToken();
  await service.save(input,binding);
  const original=(await db.query('SELECT * FROM ls_individual_trips.interest_events WHERE operation_id=$1',[input.operationId])).rows;
  await service.save({...input,operationId:randomUUID(),pickupArea:'miami_beach',locale:'he'},opaqueToken());
  const row=(await service.listOwner(owner.actor,tripConfig)).inquiries.find(i=>i.email===input.adultEmail);
  expect(row).toMatchObject({requests:2,verified:0,pickupArea:'miami_beach',locale:'he'});
  expect((await db.query('SELECT * FROM ls_individual_trips.interest_events WHERE operation_id=$1',[input.operationId])).rows).toEqual(original);
  await expect(service.listOwner(owner.actor,tripConfig,'broken')).rejects.toMatchObject({code:'INVALID_REQUEST'});
});

it('a token-table failure rolls back the full save and cannot dispatch mail',async()=>{
  const {db,store,config,clock}=fixture, callback=vi.fn(), service=new SundayKeysInterestService(store,config,clock,callback);
  const input=inquiry(), binding=opaqueToken();
  await db.exec('ALTER TABLE ls_individual_trips.interest_return_tokens RENAME TO temporarily_unavailable');
  try {
    await expect(service.save(input,binding)).rejects.toThrow();
    expect(callback).not.toHaveBeenCalled();
    expect((await db.query('SELECT * FROM ls_individual_trips.interest_events WHERE operation_id=$1',[input.operationId])).rows).toEqual([]);
    expect((await db.query('SELECT * FROM ls_individual_trips.interest_access_requests WHERE operation_id=$1',[input.operationId])).rows).toEqual([]);
  } finally {
    await db.exec('ALTER TABLE ls_individual_trips.temporarily_unavailable RENAME TO interest_return_tokens');
  }
  await expect(service.save(input,binding)).resolves.toMatchObject({saved:true});
  expect(callback).toHaveBeenCalledExactlyOnceWith(input.operationId);
});
