/** Disposable PostgreSQL WASM only. No environment DSN, provider, production
 * backup, or production recovery attestation is consumed or manufactured. */
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {expect,it} from 'vitest';
import {requirePgliteMemoryEnvironment} from '../fixtures/pglite-memory-environment.ts';
import {migrate} from '../../src/db/migration-runner.ts';
import {releaseTripTables,tripDigest,tripReleaseCatalog,tripReleaseProof,type TripReleaseClient,type TripReleaseProof,
  FISHING_INTEREST_CATALOG_SHA256,FISHING_SMS_CATALOG_SHA256,FISHING_RECOGNITION_CATALOG_SHA256,INDIVIDUAL_TRIP_PRE_INTAKE_CATALOG_SHA256,INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256} from '../../src/db/individual-trip-release.ts';
import type {AppliedMigration} from '../../src/db/migration-plan.ts';
import {INDIVIDUAL_TRIP_INTAKE_MIGRATION} from '../../src/db/individual-trip-migration.ts';

const root=new URL('../../migrations/',import.meta.url);
const entries=JSON.parse(readFileSync(new URL('manifest.json',root),'utf8')) as {name:string;sha256:string}[];
const files=entries.map(entry=>({name:entry.name,checksum:entry.sha256,sql:readFileSync(new URL(entry.name,root),'utf8')}));
const oldTables=['chat_grants','chat_nonces','delivery_receipts','memberships','operational_mail','operations','registration_receipts','state','state_chunks'];
function client(db:PGlite):TripReleaseClient {
  return {query:async<T extends object>(sql:string,values?:unknown[])=>{
    // PostgreSQL's extended query protocol does not admit multi-statement DDL.
    const result=values?await db.query<T>(sql,values):(await db.exec(sql)).at(-1);
    return {rows:(result?.rows??[]) as T[]};
  }};
}
async function ledger(db:PGlite){return (await db.query<AppliedMigration>('SELECT name,checksum FROM ls_control.migrations ORDER BY name')).rows;}
async function originalRows(db:PGlite){
  const rows:Record<string,unknown>={};
  for(const name of oldTables)rows[name]=(await db.query(`SELECT to_jsonb(t) AS row FROM ls_individual_trips.${name} t ORDER BY to_jsonb(t)::text`)).rows;
  for(const name of ['workspaces','people','accounts','sessions'])rows['identity.'+name]=(await db.query(`SELECT to_jsonb(t) AS row FROM ls_identity.${name} t ORDER BY to_jsonb(t)::text`)).rows;
  return rows;
}
async function runRelease(db:PGlite,proof:TripReleaseProof,apply=true){
  await db.exec(apply?'BEGIN':'BEGIN READ ONLY');
  try{
    await db.exec("SET LOCAL search_path TO pg_catalog; SET LOCAL lock_timeout TO '5s'; SET LOCAL statement_timeout TO '30s'");
    expect((await db.query<{locked:boolean}>('SELECT pg_try_advisory_xact_lock(541931,0) AS locked')).rows[0]?.locked).toBe(true);
    const result=await releaseTripTables(client(db),files,proof,apply);
    await db.exec('COMMIT');return result;
  }catch(error){await db.exec('ROLLBACK');throw error;}
}
function syntheticProof(migration:typeof files[number],before:AppliedMigration[],afterCatalog:string){
  return tripReleaseProof.parse({commit:'1'.repeat(40),databaseBindingSha256:tripDigest('synthetic-only-database'),caSha256:tripDigest('synthetic-only-ca'),
    systemId:'7682781321794240577',migrationSha256:migration.checksum,
    backup:{archiveSha256:tripDigest('synthetic-archive'),readbackAt:'2030-01-10T13:00:00Z'},
    restore:{archiveSha256:tripDigest('synthetic-archive'),systemId:'999',verifiedAt:'2030-01-10T14:00:00Z',
      beforeLedgerSha256:tripDigest(JSON.stringify(before)),afterCatalogSha256:afterCatalog,rollbackVerified:true},
    expiresAt:'2030-01-10T18:00:00Z'});
}
async function trialCatalog(db:PGlite,index:number){
  await db.exec('BEGIN; SET LOCAL search_path TO pg_catalog');
  try{await db.exec(files[index]!.sql);return await tripReleaseCatalog(client(db));}
  finally{await db.exec('ROLLBACK');}
}
async function seed(db:PGlite){
  const workspace=randomUUID(),account=randomUUID(),operation=randomUUID(),household=randomUUID();
  const at=new Date('2030-01-09T00:00:00Z');
  await db.query('INSERT INTO ls_identity.workspaces(id,created_at) VALUES($1,$2)',[workspace,at]);
  await db.query("INSERT INTO ls_identity.people(id,workspace_id,kind,profile_ciphertext,created_at) VALUES($1,$2,'adult','synthetic-private-profile',$3)",[account,workspace,at]);
  await db.query("INSERT INTO ls_identity.accounts(id,workspace_id,role,state,locale,email_blind,email_ciphertext,email_verified_at,password_hash,created_at,updated_at) VALUES($1,$2,'parent','active','he',$3,'synthetic-private-email',$4,'synthetic-private-password',$4,$4)",[account,workspace,'a'.repeat(64),at]);
  await db.query('INSERT INTO ls_identity.sessions(token_digest,workspace_id,account_id,created_at,expires_at) VALUES($1,$2,$3,$4,$5)',['b'.repeat(64),workspace,account,at,new Date('2031-01-01')]);
  await db.query("INSERT INTO ls_individual_trips.state VALUES($1,7,'synthetic-private-encrypted-state',$2)",[workspace,at]);
  await db.query("INSERT INTO ls_individual_trips.state_chunks VALUES($1,7,0,'synthetic-private-chunk')",[workspace]);
  await db.query("INSERT INTO ls_individual_trips.memberships VALUES($1,$2,$3,'active',$4,NULL)",[workspace,account,household,at]);
  await db.query("INSERT INTO ls_individual_trips.operations VALUES($1,$2,$3,$4,'synthetic-private-reply',$5)",[workspace,operation,account,'c'.repeat(64),at]);
  await db.query("INSERT INTO ls_individual_trips.registration_receipts(workspace_id,operation_id,request_id,request_digest,version,delivery_state,created_at,updated_at) VALUES($1,$2,$3,$4,'fishing-adult-registration-v1','suppressed',$5,$5)",[workspace,operation,randomUUID(),'d'.repeat(64),at]);
  return {workspace,account,operation,at};
}

it.each(['complete','selective'] as const)('restores a fresh %s predecessor, rolls back rejected 0154, and applies only the exact additive schema',async(kind)=>{
  requirePgliteMemoryEnvironment(process.env);
  for(const file of files)expect(createHash('sha256').update(file.sql).digest('hex')).toBe(file.checksum);
  let db=new PGlite();
  try{
    const predecessor=kind==='complete'?files.slice(0,72):[...files.slice(0,67),...files.slice(70,72)];
    await migrate(client(db),predecessor,false);
    const legacyCatalog=await trialCatalog(db,72);
    expect(legacyCatalog).toEqual({tables:9,sha256:INDIVIDUAL_TRIP_PRE_INTAKE_CATALOG_SHA256});
    const legacyProof=syntheticProof(files[72]!,await ledger(db),legacyCatalog.sha256);
    expect((await runRelease(db,legacyProof)).applied).toBe(1);
    expect((await runRelease(db,legacyProof,false)).applied).toBe(0);
    const ids=await seed(db),before=await ledger(db),beforeRows=await originalRows(db),beforeCatalog=await tripReleaseCatalog(client(db));
    const archive=await db.dumpDataDir('none');
    expect(archive.size).toBeGreaterThan(0);
    await db.close();
    db=new PGlite({loadDataDir:archive});
    // This new instance reads the restored data, not the original connection.
    expect(await ledger(db)).toEqual(before);
    expect(await originalRows(db)).toEqual(beforeRows);
    expect(await tripReleaseCatalog(client(db))).toEqual(beforeCatalog);
    const afterCatalog=await trialCatalog(db,73);
    expect(afterCatalog).toEqual({tables:11,sha256:INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256});
    expect(await ledger(db)).toEqual(before);
    expect(await tripReleaseCatalog(client(db))).toEqual(beforeCatalog);
    const proof=tripReleaseProof.parse({...legacyProof,migrationSha256:files[73]!.checksum,
      restore:{...legacyProof.restore,beforeLedgerSha256:tripDigest(JSON.stringify(before)),
        beforeCatalogSha256:beforeCatalog.sha256,afterCatalogSha256:afterCatalog.sha256,
        rollbackCatalogSha256:beforeCatalog.sha256,rollbackLedgerSha256:tripDigest(JSON.stringify(before)),previousTablesUnchanged:true}});
    if(proof.migrationSha256!==INDIVIDUAL_TRIP_INTAKE_MIGRATION.sha256)throw Error('Expected the intake proof branch');
    await expect(runRelease(db,proof,false)).rejects.toThrow('TRIP_RELEASE_SCHEMA_PENDING');
    await expect(runRelease(db,{...proof,restore:{...proof.restore,afterCatalogSha256:'0'.repeat(64)}})).rejects.toThrow('TRIP_RELEASE_CATALOG_MISMATCH');
    expect(await ledger(db)).toEqual(before);
    expect(await originalRows(db)).toEqual(beforeRows);
    expect(await tripReleaseCatalog(client(db))).toEqual(beforeCatalog);
    await db.exec('BEGIN; ALTER TABLE ls_individual_trips.state ADD COLUMN synthetic_drift integer');
    await expect(releaseTripTables(client(db),files,proof,true)).rejects.toThrow('TRIP_RELEASE_PREDECESSOR_CATALOG_MISMATCH');
    await db.exec('ROLLBACK');
    await db.exec('BEGIN; CREATE TABLE ls_individual_trips.pending_intakes(synthetic integer)');
    await expect(releaseTripTables(client(db),files,proof,true)).rejects.toThrow('TRIP_RELEASE_CATALOG_MISMATCH');
    await db.exec('ROLLBACK');
    const receipt=await runRelease(db,proof);
    expect(receipt).toMatchObject({installed:true,applied:1,migrationName:files[73]!.name,migrationSha256:files[73]!.checksum,ledgerRows:before.length+1});
    expect(await ledger(db)).toEqual([...before,{name:files[73]!.name,checksum:files[73]!.checksum}]);
    expect(await originalRows(db)).toEqual(beforeRows);
    expect(await tripReleaseCatalog(client(db),'before-intake')).toEqual(beforeCatalog);
    expect(await tripReleaseCatalog(client(db))).toEqual(afterCatalog);
    for(const table of ['pending_intakes','recovery_requests'])expect((await db.query<{n:number}>(`SELECT count(*)::integer AS n FROM ls_individual_trips.${table}`)).rows[0]?.n).toBe(0);
    for(const apply of [false,true])expect((await runRelease(db,proof,apply)).applied).toBe(0);
    await expect(runRelease(db,{...proof,restore:{...proof.restore,beforeLedgerSha256:'0'.repeat(64)}})).rejects.toThrow('TRIP_RELEASE_BASELINE_MISMATCH');
    await expect(runRelease(db,legacyProof,false)).rejects.toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
    await db.query("INSERT INTO ls_individual_trips.pending_intakes VALUES($1,$2,$3,'fishing-trip-intake-v1','synthetic-private-intake',$4,NULL)",[ids.workspace,ids.operation,ids.account,ids.at]);
    await db.query("INSERT INTO ls_individual_trips.recovery_requests VALUES($1,$2,'synthetic-email-blind',$3)",[ids.workspace,ids.operation,ids.at]);
    await expect(db.query("INSERT INTO ls_individual_trips.pending_intakes VALUES($1,$2,$3,'fishing-trip-intake-v1','synthetic-private-intake',$4,NULL)",[ids.workspace,randomUUID(),ids.account,ids.at])).rejects.toThrow(/foreign key/);
    expect((await runRelease(db,proof,false)).applied).toBe(0);
    expect(await originalRows(db)).toEqual(beforeRows);
    const priorLedger=await ledger(db), priorHash=tripDigest(JSON.stringify(priorLedger));
    const recognized=await trialCatalog(db,74);
    expect(recognized).toEqual({tables:16,sha256:FISHING_RECOGNITION_CATALOG_SHA256});
    const recognitionProof=tripReleaseProof.parse({...proof,migrationSha256:files[74]!.checksum,restore:{
      ...proof.restore,beforeLedgerSha256:priorHash,rollbackLedgerSha256:priorHash,beforeCatalogSha256:afterCatalog.sha256,
      rollbackCatalogSha256:afterCatalog.sha256,afterCatalogSha256:recognized.sha256}});
    await expect(runRelease(db,recognitionProof,false)).rejects.toThrow('TRIP_RELEASE_SCHEMA_PENDING');
    await db.exec('BEGIN; CREATE TABLE ls_individual_trips.recognition_media(synthetic integer)');
    await expect(releaseTripTables(client(db),files,recognitionProof,true)).rejects.toThrow('TRIP_RELEASE_CATALOG_MISMATCH');
    await db.exec('ROLLBACK');
    expect((await runRelease(db,recognitionProof)).applied).toBe(1);
    expect((await runRelease(db,recognitionProof,false)).applied).toBe(0);
    expect(await tripReleaseCatalog(client(db),'before-recognition')).toEqual(afterCatalog);
    expect(await originalRows(db)).toEqual(beforeRows);
    for(const table of ['pending_intakes','recovery_requests'])expect((await db.query<{n:number}>(`SELECT count(*)::integer AS n FROM ls_individual_trips.${table}`)).rows[0]?.n).toBe(1);
    const smsPriorLedger=await ledger(db), smsPriorHash=tripDigest(JSON.stringify(smsPriorLedger));
    const smsCatalog=await trialCatalog(db,75);
    expect(smsCatalog).toEqual({tables:18,sha256:FISHING_SMS_CATALOG_SHA256});
    const smsProof=tripReleaseProof.parse({...recognitionProof,migrationSha256:files[75]!.checksum,restore:{
      ...recognitionProof.restore,beforeLedgerSha256:smsPriorHash,rollbackLedgerSha256:smsPriorHash,beforeCatalogSha256:recognized.sha256,
      rollbackCatalogSha256:recognized.sha256,afterCatalogSha256:smsCatalog.sha256}});
    await expect(runRelease(db,smsProof,false)).rejects.toThrow('TRIP_RELEASE_SCHEMA_PENDING');
    await db.exec('BEGIN; CREATE TABLE ls_individual_trips.sms_inquiries(synthetic integer)');
    await expect(releaseTripTables(client(db),files,smsProof,true)).rejects.toThrow('TRIP_RELEASE_CATALOG_MISMATCH');
    await db.exec('ROLLBACK');
    expect(await ledger(db)).toEqual(smsPriorLedger);
    expect((await runRelease(db,smsProof)).applied).toBe(1);
    expect((await runRelease(db,smsProof,false)).applied).toBe(0);
    expect(await tripReleaseCatalog(client(db),'before-sms')).toEqual(recognized);
    const interestPriorLedger=await ledger(db), interestPriorHash=tripDigest(JSON.stringify(interestPriorLedger));
    const interestCatalog=await trialCatalog(db,76);
    expect(interestCatalog).toEqual({tables:23,sha256:FISHING_INTEREST_CATALOG_SHA256});
    const interestProof=tripReleaseProof.parse({...smsProof,migrationSha256:files[76]!.checksum,restore:{
      ...smsProof.restore,beforeLedgerSha256:interestPriorHash,rollbackLedgerSha256:interestPriorHash,
      beforeCatalogSha256:smsCatalog.sha256,rollbackCatalogSha256:smsCatalog.sha256,afterCatalogSha256:interestCatalog.sha256}});
    await expect(runRelease(db,interestProof,false)).rejects.toThrow('TRIP_RELEASE_SCHEMA_PENDING');
    await db.exec('BEGIN; CREATE TABLE ls_individual_trips.interests(unexpected integer)');
    await expect(releaseTripTables(client(db),files,interestProof,true)).rejects.toThrow('TRIP_RELEASE_CATALOG_MISMATCH');
    await db.exec('ROLLBACK');
    expect(await ledger(db)).toEqual(interestPriorLedger);
    expect((await runRelease(db,interestProof)).applied).toBe(1);
    expect((await runRelease(db,interestProof,false)).applied).toBe(0);
    expect(await tripReleaseCatalog(client(db),'before-interest')).toEqual(smsCatalog);
    expect(await originalRows(db)).toEqual(beforeRows);
  }finally{await db.close();}
},120000);
