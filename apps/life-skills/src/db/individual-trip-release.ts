import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppliedMigration, Migration } from './migration-plan.ts';
import { fishingInterestUpgradePlan,FISHING_INTEREST_MIGRATION,fishingSmsUpgradePlan,FISHING_SMS_MIGRATION,fishingRecognitionUpgradePlan, FISHING_RECOGNITION_MIGRATION, individualTripUpgradePlan, individualTripIntakeUpgradePlan, INDIVIDUAL_TRIP_MIGRATION, INDIVIDUAL_TRIP_INTAKE_MIGRATION } from './individual-trip-migration.ts';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
// The 0153 isolated restore and deployed catalog used this exact fingerprint.
export const INDIVIDUAL_TRIP_PRE_INTAKE_CATALOG_SHA256 = '754dfadf2c867467dab660c31840fdf25f2f30d72823d47c314b2e17481b3d02';
export const INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256 = 'c2d01bcc0332f9b257647584d8c013cd0db477885b0d9689ae60490319d11a2e';
export const FISHING_RECOGNITION_CATALOG_SHA256 = '27bcb78d3c097aa912161cfe9cab0dfee8968fbdac959fdd27c78dc7663d6663';
export const FISHING_SMS_CATALOG_SHA256 = 'eb1f99fe7f9857646b622571eee53ba2f55dffb84acd9d6851c612e7190f907b';
export const FISHING_INTEREST_CATALOG_SHA256 = 'ba90dc5b33a967f4a244aec51f049045e34bb1f6cebbfc51585fba3d313d95e4';
const recovery = z.strictObject({archiveSha256:digest, systemId:z.string().regex(/^\d+$/),
  verifiedAt:z.iso.datetime(), beforeLedgerSha256:digest, afterCatalogSha256:digest, rollbackVerified:z.literal(true)});
const proofFields = {
  commit: z.string().regex(/^[a-f0-9]{40}$/), databaseBindingSha256: digest, caSha256: digest,
  systemId: z.literal('7682781321794240577'),
  backup: z.strictObject({archiveSha256:digest, readbackAt:z.iso.datetime()}),
  expiresAt:z.iso.datetime(),
};
export const tripReleaseProof = z.discriminatedUnion('migrationSha256',[
  z.strictObject({...proofFields,migrationSha256:z.literal(INDIVIDUAL_TRIP_MIGRATION.sha256),restore:recovery}),
  z.strictObject({...proofFields,migrationSha256:z.literal(INDIVIDUAL_TRIP_INTAKE_MIGRATION.sha256),
    restore:recovery.extend({beforeCatalogSha256:z.literal(INDIVIDUAL_TRIP_PRE_INTAKE_CATALOG_SHA256),rollbackCatalogSha256:digest,
      rollbackLedgerSha256:digest,previousTablesUnchanged:z.literal(true)})}),
  z.strictObject({...proofFields,migrationSha256:z.literal(FISHING_RECOGNITION_MIGRATION.sha256),
    restore:recovery.extend({beforeCatalogSha256:z.literal(INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256),rollbackCatalogSha256:digest,
      rollbackLedgerSha256:digest,previousTablesUnchanged:z.literal(true)})}),
  z.strictObject({...proofFields,migrationSha256:z.literal(FISHING_INTEREST_MIGRATION.sha256),
    restore:recovery.extend({beforeCatalogSha256:z.literal(FISHING_SMS_CATALOG_SHA256),rollbackCatalogSha256:digest,
      rollbackLedgerSha256:digest,previousTablesUnchanged:z.literal(true)})}),
  z.strictObject({...proofFields,migrationSha256:z.literal(FISHING_SMS_MIGRATION.sha256),
    restore:recovery.extend({beforeCatalogSha256:z.literal(FISHING_RECOGNITION_CATALOG_SHA256),rollbackCatalogSha256:digest,
      rollbackLedgerSha256:digest,previousTablesUnchanged:z.literal(true)})}),
]);
export type TripReleaseProof = z.infer<typeof tripReleaseProof>;
export const tripDigest = (value:string) => createHash('sha256').update(value).digest('hex');
export interface TripReleaseClient {
  query<T extends object>(sql:string, values?:unknown[]):Promise<{rows:T[]}>;
}
export function validateTripProof(proof:TripReleaseProof, target:{mergedCommit:string;databaseBindingSha256:string},ca:string,now=Date.now()) {
  const backupAt=Date.parse(proof.backup.readbackAt), restoredAt=Date.parse(proof.restore.verifiedAt), expiresAt=Date.parse(proof.expiresAt);
  if(proof.commit!==target.mergedCommit || proof.databaseBindingSha256!==target.databaseBindingSha256 || proof.caSha256!==tripDigest(ca)
      || proof.restore.systemId===proof.systemId || proof.backup.archiveSha256!==proof.restore.archiveSha256
      || backupAt>restoredAt || restoredAt>now || now-backupAt>7*86400000 || expiresAt<=now || expiresAt>restoredAt+86400000) {
    throw Error('TRIP_RELEASE_RECOVERY_PROOF_MISMATCH');
  }
  if(proof.migrationSha256!==INDIVIDUAL_TRIP_MIGRATION.sha256
      && (proof.restore.beforeCatalogSha256!==proof.restore.rollbackCatalogSha256
        || proof.restore.beforeLedgerSha256!==proof.restore.rollbackLedgerSha256
        || proof.restore.afterCatalogSha256!==(proof.migrationSha256===FISHING_INTEREST_MIGRATION.sha256 ? FISHING_INTEREST_CATALOG_SHA256 : proof.migrationSha256===FISHING_SMS_MIGRATION.sha256 ? FISHING_SMS_CATALOG_SHA256 : proof.migrationSha256===FISHING_RECOGNITION_MIGRATION.sha256 ? FISHING_RECOGNITION_CATALOG_SHA256 : INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256))) {
    throw Error('TRIP_RELEASE_RECOVERY_PROOF_MISMATCH');
  }
}

/** Definitions are sorted by PostgreSQL before hashing. Include keys, FK actions,
 * defaults, column nullability, indexes and any triggers without reading rows. */
export async function tripReleaseCatalog(db:TripReleaseClient,scope:'all'|'before-intake'|'before-recognition'|'before-sms'|'before-interest'='all') {
  const {rows}=await db.query<{kind:string;name:string;definition:string}>(`
    WITH relations AS (
      SELECT c.oid,c.relname,c.relpersistence,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='ls_individual_trips' AND c.relkind IN ('r','p','v','m','f','S')
        ${scope==='before-interest'?"AND c.relname NOT IN ('interest_contacts','interests','interest_events','interest_access_requests','interest_return_tokens')":''}
        ${scope==='before-sms'?"AND c.relname NOT IN ('sms_inquiries','sms_receipts')":''}
        ${scope==='before-recognition'?"AND c.relname NOT IN ('recognition_records','recognition_events','recognition_media','recognition_media_chunks','recognition_operations')":''}
        ${scope==='before-intake'?"AND c.relname NOT IN ('pending_intakes','recovery_requests')":''}
    ), entries AS (
      SELECT 'relation' AS kind, relname::text AS name, relkind::text || relpersistence::text AS definition FROM relations
      UNION ALL SELECT 'column',r.relname||'.'||a.attname,concat_ws('|',a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid))
        FROM relations r JOIN pg_attribute a ON a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped
        LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
      UNION ALL SELECT 'constraint',r.relname||'.'||c.conname,pg_get_constraintdef(c.oid) FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid WHERE c.contype<>'n'
      UNION ALL SELECT 'index',i.relname,pg_get_indexdef(i.oid) FROM relations r JOIN pg_index x ON x.indrelid=r.oid JOIN pg_class i ON i.oid=x.indexrelid
      UNION ALL SELECT 'trigger',r.relname||'.'||t.tgname,pg_get_triggerdef(t.oid) FROM relations r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE NOT t.tgisinternal
    ) SELECT kind,name,definition FROM entries ORDER BY kind COLLATE "C",name COLLATE "C"`);
  return {tables:rows.filter(r=>r.kind==='relation').length, sha256:tripDigest(JSON.stringify(rows))};
}

/** Caller owns a single transaction. Unrecognized history or partial objects
 * abort before application. Retrying after a committed migration is read-only. */
export async function releaseTripTables(db:TripReleaseClient,files:readonly Migration[],proof:TripReleaseProof,apply:boolean) {
  const history=(await db.query<AppliedMigration>('SELECT name,checksum FROM ls_control.migrations ORDER BY name')).rows;
  const interest = proof.migrationSha256===FISHING_INTEREST_MIGRATION.sha256;
  const sms = proof.migrationSha256===FISHING_SMS_MIGRATION.sha256;
  const recognition = proof.migrationSha256===FISHING_RECOGNITION_MIGRATION.sha256;
  const intake = proof.migrationSha256===INDIVIDUAL_TRIP_INTAKE_MIGRATION.sha256;
  const plan = interest ? fishingInterestUpgradePlan : sms ? fishingSmsUpgradePlan : recognition ? fishingRecognitionUpgradePlan : intake ? individualTripIntakeUpgradePlan : individualTripUpgradePlan;
  const {installed,trip}=plan(files,history);
  const predecessor=installed?history.slice(0,-1):history;
  if(tripDigest(JSON.stringify(predecessor))!==proof.restore.beforeLedgerSha256)throw Error('TRIP_RELEASE_BASELINE_MISMATCH');
  const exists=(await db.query<{present:boolean}>("SELECT to_regnamespace('ls_individual_trips') IS NOT NULL AS present")).rows[0]?.present;
  if(exists!==(interest||sms||recognition||intake||installed))throw Error('TRIP_RELEASE_NAMESPACE_MISMATCH');
  const beforeTables=interest?18:sms?16:recognition?11:9, afterTables=interest?23:sms?18:recognition?16:intake?11:9;
  const scope=interest?'before-interest':sms?'before-sms':recognition?'before-recognition':'before-intake';
  if(proof.migrationSha256!==INDIVIDUAL_TRIP_MIGRATION.sha256) {
    const before=await tripReleaseCatalog(db,scope);
    if(before.tables!==beforeTables || before.sha256!==proof.restore.beforeCatalogSha256)throw Error('TRIP_RELEASE_PREDECESSOR_CATALOG_MISMATCH');
    const catalog=await tripReleaseCatalog(db);
    if(catalog.tables!==(installed?afterTables:beforeTables) || (!installed && catalog.sha256!==before.sha256))throw Error('TRIP_RELEASE_CATALOG_MISMATCH');
  }
  if(!installed) {
    if(!apply)throw Error('TRIP_RELEASE_SCHEMA_PENDING');
    await db.query(trip.sql);
    await db.query('INSERT INTO ls_control.migrations(name,checksum) VALUES($1,$2)',[trip.name,trip.checksum]);
  }
  if(proof.migrationSha256!==INDIVIDUAL_TRIP_MIGRATION.sha256) {
    const preserved=await tripReleaseCatalog(db,scope);
    if(preserved.tables!==beforeTables || preserved.sha256!==proof.restore.beforeCatalogSha256)throw Error('TRIP_RELEASE_PREDECESSOR_CATALOG_MISMATCH');
  }
  const catalog=await tripReleaseCatalog(db);
  if(catalog.tables!==afterTables || catalog.sha256!==proof.restore.afterCatalogSha256
      || (interest && catalog.sha256!==FISHING_INTEREST_CATALOG_SHA256)
      || (sms && catalog.sha256!==FISHING_SMS_CATALOG_SHA256)
      || (recognition && catalog.sha256!==FISHING_RECOGNITION_CATALOG_SHA256)
      || (intake && catalog.sha256!==INDIVIDUAL_TRIP_INTAKE_CATALOG_SHA256))throw Error('TRIP_RELEASE_CATALOG_MISMATCH');
  return {installed:true,applied:installed?0:1,migrationName:trip.name,migrationSha256:trip.checksum,catalogSha256:catalog.sha256,ledgerRows:predecessor.length+1};
}
