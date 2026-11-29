import {expect,it} from 'vitest';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tripDigest,tripReleaseProof,validateTripProof,INDIVIDUAL_TRIP_PRE_INTAKE_CATALOG_SHA256,INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256} from '../../src/db/individual-trip-release.ts';
import {INDIVIDUAL_TRIP_MIGRATION,INDIVIDUAL_TRIP_INTAKE_MIGRATION} from '../../src/db/individual-trip-migration.ts';
import {inquirySchemaTarget} from '../../src/db/inquiry-email-control-schema-release.ts';

const target={mergedCommit:'1'.repeat(40),databaseBindingSha256:tripDigest('synthetic-database')};
const ca='synthetic-ca', now=Date.parse('2030-01-10T16:00:00Z');
function proof(){
  return tripReleaseProof.parse({commit:target.mergedCommit,databaseBindingSha256:target.databaseBindingSha256,caSha256:tripDigest(ca),
    systemId:'7682781321794240577',migrationSha256:INDIVIDUAL_TRIP_MIGRATION.sha256,expiresAt:'2030-01-10T18:00:00Z',
    backup:{archiveSha256:tripDigest('encrypted-archive'),readbackAt:'2030-01-10T13:00:00Z'},
    restore:{archiveSha256:tripDigest('encrypted-archive'),systemId:'999',verifiedAt:'2030-01-10T14:00:00Z',
      beforeLedgerSha256:tripDigest('prior-ledger'),afterCatalogSha256:tripDigest('trip-catalog'),rollbackVerified:true}});
}
it('matches the current target, the recoverable archive and a distinct restore cluster',()=>{
  expect(()=>validateTripProof(proof(),target,ca,now)).not.toThrow();
  for(const key of ['commit','databaseBindingSha256','caSha256'] as const){
    const p=proof();p[key]='c'.repeat(64);expect(()=>validateTripProof(p,target,ca,now)).toThrow();
  }
  const wrongArchive=proof();wrongArchive.restore.archiveSha256=tripDigest('different-archive');
  expect(()=>validateTripProof(wrongArchive,target,ca,now)).toThrow();
  const sameCluster=proof();sameCluster.restore.systemId=sameCluster.systemId;
  expect(()=>validateTripProof(sameCluster,target,ca,now)).toThrow();
});
function intakeProof(){
  const previous=proof();
  return {...previous,migrationSha256:INDIVIDUAL_TRIP_INTAKE_MIGRATION.sha256,
    restore:{...previous.restore,afterCatalogSha256:INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256,beforeCatalogSha256:INDIVIDUAL_TRIP_PRE_INTAKE_CATALOG_SHA256,
      rollbackCatalogSha256:INDIVIDUAL_TRIP_PRE_INTAKE_CATALOG_SHA256,
      rollbackLedgerSha256:previous.restore.beforeLedgerSha256,previousTablesUnchanged:true}};
}
it('requires fresh target-specific restore and rollback evidence for 0154, preserving the 0153 proof contract',()=>{
  const p=tripReleaseProof.parse(intakeProof());
  expect(()=>validateTripProof(p,target,ca,now)).not.toThrow();
  expect(tripReleaseProof.safeParse({...proof(),migrationSha256:INDIVIDUAL_TRIP_INTAKE_MIGRATION.sha256}).success).toBe(false);
  for(const field of ['beforeCatalogSha256','rollbackCatalogSha256','rollbackLedgerSha256','previousTablesUnchanged']){
    const missing=intakeProof();Reflect.deleteProperty(missing.restore,field);
    expect(tripReleaseProof.safeParse(missing).success).toBe(false);
  }
  expect(tripReleaseProof.safeParse({...intakeProof(),restore:{...intakeProof().restore,previousTablesUnchanged:false}}).success).toBe(false);
  expect(tripReleaseProof.safeParse({...intakeProof(),restore:{...intakeProof().restore,beforeCatalogSha256:'0'.repeat(64)}}).success).toBe(false);
  for(const field of ['rollbackCatalogSha256','rollbackLedgerSha256','afterCatalogSha256'] as const){
    const bad=intakeProof();bad.restore[field]='0'.repeat(64);
    expect(()=>validateTripProof(tripReleaseProof.parse(bad),target,ca,now)).toThrow('TRIP_RELEASE_RECOVERY_PROOF_MISMATCH');
  }
  expect(tripReleaseProof.safeParse({...intakeProof(),migrationSha256:'f'.repeat(64)}).success).toBe(false);
});
it.each(['--apply','--verify-only'])('the actual %s CLI rejects an old 0153 proof before any database connection',mode=>{
  const t=inquirySchemaTarget;
  // Defense in depth: even a regression removing the target gate cannot open
  // a socket. The subprocess receives only synthetic target/credential values.
  const denyNetwork='data:text/javascript,'+encodeURIComponent("import {Socket} from 'node:net';Socket.prototype.connect=function(){throw Error('TEST_REAL_NETWORK_DENIED')};");
  const result=spawnSync(process.execPath,['--import',denyNetwork,'--conditions=react-server','--import','tsx','scripts/release-individual-trips.ts',mode],{
    cwd:fileURLToPath(new URL('../../',import.meta.url)),encoding:'utf8',timeout:15000,
    env:{NODE_ENV:'test',SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,TMP:process.env.TMP,
      RAILWAY_PROJECT_ID:t.projectId,RAILWAY_ENVIRONMENT_ID:t.environmentId,RAILWAY_SERVICE_ID:t.appServiceId,
      RAILWAY_DEPLOYMENT_ID:'44444444-4444-4444-8444-444444444444',RAILWAY_GIT_COMMIT_SHA:target.mergedCommit,
      LIFE_SKILLS_RELEASE_COMMIT:target.mergedCommit,LS_APP_ORIGIN:t.appOrigin,LS_DATABASE_TLS:'verify-full',LS_DATABASE_CA:ca,
      LS_DATABASE_URL:'postgresql://synthetic:synthetic@postgres.railway.internal:5432/railway',
      LS_IDENTITY_WORKSPACE_ID:'22222222-2222-4222-8222-222222222222',LS_INDIVIDUAL_TRIPS_WORKSPACE_ID:'22222222-2222-4222-8222-222222222222',
      LS_PROVIDER_INDEX_OWNER_ACCOUNT_ID:'33333333-3333-4333-8333-333333333333',LS_INDIVIDUAL_TRIPS_OWNER_ACCOUNT_ID:'33333333-3333-4333-8333-333333333333',
      LS_INDIVIDUAL_TRIPS_SCHEMA_PROOF_JSON:JSON.stringify(proof())}});
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr.trim()).toBe('TRIP_RELEASE_PROOF_TARGET_MISMATCH');
},20000);
it('rejects expired, stale or chronologically impossible recovery evidence',()=>{
  for(const [kind,date] of [['backup','2030-01-01T00:00:00Z'],['backup','2030-01-10T15:00:00Z'],
    ['restore','2030-01-10T17:00:00Z'],['expiry','2030-01-10T16:00:00Z'],['expiry','2030-01-15T00:00:00Z']]){
    const p=proof();
    if(kind==='backup')p.backup.readbackAt=date!;
    else if(kind==='restore')p.restore.verifiedAt=date!;
    else p.expiresAt=date!;
    expect(()=>validateTripProof(p,target,ca,now)).toThrow();
  }
});
