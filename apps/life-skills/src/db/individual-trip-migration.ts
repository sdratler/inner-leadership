import { createHash } from 'node:crypto';
import type { AppliedMigration, Migration } from './migration-plan.ts';

export const INDIVIDUAL_TRIP_MIGRATION = Object.freeze({
  name: '0153_ls_individual_fishing_trips.sql',
  sha256: '9b2f2275ef99791c1fd6a24a617f8cc252208016ca0f6d001e9c30d423257a1d',
});
export const INDIVIDUAL_TRIP_INTAKE_MIGRATION = Object.freeze({
  name: '0154_ls_individual_fishing_intakes.sql',
  sha256: '7bbf980e71216f0a996c86be7aabb175e31206a0f2a9016408f289fe4b5dc787',
});
export const FISHING_RECOGNITION_MIGRATION = Object.freeze({
  name: '0155_ls_fishing_recognition.sql',
  sha256: 'd5ea260669cbfd4b42f8203201b7ebfe234ff66142827a3985b12abafb2eea13',
});
const predecessorDigest = 'e09c4a9d43608609aaf83ca391168b60d4d7604a816c9744e50d73371134d3af';
export const FISHING_SMS_MIGRATION = Object.freeze({
  name:'0156_ls_fishing_sms.sql',sha256:'bb5b05169bd4b1d54f4214ff3fdbda02a296d2fd6ffec7b693a5ca0fdc5a3d50',
});
export const FISHING_INTEREST_MIGRATION = Object.freeze({
  name: '0157_ls_fishing_interests.sql',
  sha256: 'c2f05f6c2823884d96168c7af42ea6e54b025e0439689418ab0dc23e94d41952',
});
export function isFishingInterestMigration(file: Migration | undefined): boolean {
  return !!file && file.name === FISHING_INTEREST_MIGRATION.name &&
    file.checksum === FISHING_INTEREST_MIGRATION.sha256 && hash(file.sql) === file.checksum;
}
const hash = (value:string) => createHash('sha256').update(value).digest('hex');
export function isFishingSmsMigration(file:Migration|undefined):boolean {
  return !!file && file.name===FISHING_SMS_MIGRATION.name && file.checksum===FISHING_SMS_MIGRATION.sha256 && hash(file.sql)===file.checksum;
}

export function isIndividualTripMigration(file:Migration|undefined):boolean {
  return !!file && file.name === INDIVIDUAL_TRIP_MIGRATION.name
    && file.checksum === INDIVIDUAL_TRIP_MIGRATION.sha256 && hash(file.sql) === file.checksum;
}
export function isIndividualTripIntakeMigration(file:Migration|undefined):boolean {
  return !!file && file.name === INDIVIDUAL_TRIP_INTAKE_MIGRATION.name
    && file.checksum === INDIVIDUAL_TRIP_INTAKE_MIGRATION.sha256 && hash(file.sql) === file.checksum;
}

export function isFishingRecognitionMigration(file:Migration|undefined):boolean {
  return !!file && file.name === FISHING_RECOGNITION_MIGRATION.name
    && file.checksum === FISHING_RECOGNITION_MIGRATION.sha256 && hash(file.sql) === file.checksum;
}

/** The production Fishing ledger may omit three separately owned school
 * migrations. Accept only the exact prior ledger and this checked addition. */
export function individualTripUpgradePlan(files:readonly Migration[],history:readonly AppliedMigration[]) {
  const previous = files.slice(0,72), trip = files[72];
  const source = previous.map(f=>({name:f.name,sha256:f.checksum}));
  if (files.length < 73 || files.length > 77
      || (files.length >= 74 && !isIndividualTripIntakeMigration(files[73]))
      || (files.length >= 75 && !isFishingRecognitionMigration(files[74]))
      || (files.length >= 76 && !isFishingSmsMigration(files[75]))
      || (files.length === 77 && !isFishingInterestMigration(files[76]))
      || hash(JSON.stringify(source)) !== predecessorDigest
      || previous.some(f=>hash(f.sql)!==f.checksum) || !trip || !isIndividualTripMigration(trip)) {
    throw new Error('TRIP_SCHEMA_SOURCE_MISMATCH');
  }
  const installed = history.at(-1)?.name === trip.name;
  const before = installed ? history.slice(0,-1) : history;
  const expected = before.length === 69 ? [...previous.slice(0,67), ...previous.slice(70)] : previous;
  if (before.length !== expected.length || before.some((row,i)=>row.name!==expected[i]?.name || row.checksum!==expected[i]?.checksum)
      || (installed && history.at(-1)?.checksum !== trip.checksum)) {
    throw new Error('TRIP_SCHEMA_HISTORY_MISMATCH');
  }
  return {installed,trip};
}

/** This addition requires the exact installed 0153 predecessor. The three
 * deferred school migrations remain deferred in a selective Fishing ledger. */
export function individualTripIntakeUpgradePlan(files:readonly Migration[],history:readonly AppliedMigration[]) {
  const trip = files[73];
  if (files.length < 74 || !trip || !isIndividualTripIntakeMigration(trip)) {
    throw new Error('TRIP_SCHEMA_SOURCE_MISMATCH');
  }
  const installed = history.at(-1)?.name === trip.name;
  const before = installed ? history.slice(0,-1) : history;
  if (!individualTripUpgradePlan(files,before).installed
      || (installed && history.at(-1)?.checksum !== trip.checksum)) {
    throw new Error('TRIP_SCHEMA_HISTORY_MISMATCH');
  }
  return {installed,trip};
}

/** Preserve the exact installed intake predecessor, including the selective school deferrals. */
export function fishingRecognitionUpgradePlan(files:readonly Migration[],history:readonly AppliedMigration[]) {
  const trip=files[74];
  if(files.length<75 || !trip || !isFishingRecognitionMigration(trip)) throw Error('TRIP_SCHEMA_SOURCE_MISMATCH');
  const installed=history.at(-1)?.name===trip.name;
  const before=installed ? history.slice(0,-1) : history;
  if(!individualTripIntakeUpgradePlan(files,before).installed || (installed && history.at(-1)?.checksum!==trip.checksum)) {
    throw Error('TRIP_SCHEMA_HISTORY_MISMATCH');
  }
  return {installed,trip};
}

export function fishingSmsUpgradePlan(files:readonly Migration[],history:readonly AppliedMigration[]) {
  const trip=files[75];
  if(files.length<76 || !trip || !isFishingSmsMigration(trip)) throw Error('TRIP_SCHEMA_SOURCE_MISMATCH');
  const installed=history.at(-1)?.name===trip.name;
  const before=installed ? history.slice(0,-1) : history;
  if(!fishingRecognitionUpgradePlan(files,before).installed || (installed && history.at(-1)?.checksum!==trip.checksum)) {
    throw Error('TRIP_SCHEMA_HISTORY_MISMATCH');
  }
  return {installed,trip};
}

export function fishingInterestUpgradePlan(files: readonly Migration[], history: readonly AppliedMigration[]) {
  const trip = files[76];
  if (files.length !== 77 || !trip || !isFishingInterestMigration(trip)) throw Error('TRIP_SCHEMA_SOURCE_MISMATCH');
  const installed = history.at(-1)?.name === trip.name;
  const before = installed ? history.slice(0, -1) : history;
  if (!fishingSmsUpgradePlan(files, before).installed || (installed && history.at(-1)?.checksum !== trip.checksum)) {
    throw Error('TRIP_SCHEMA_HISTORY_MISMATCH');
  }
  return { installed, trip };
}
