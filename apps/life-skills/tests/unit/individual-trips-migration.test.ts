import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fishingInterestUpgradePlan, fishingSmsUpgradePlan, fishingRecognitionUpgradePlan, individualTripUpgradePlan, individualTripIntakeUpgradePlan } from '../../src/db/individual-trip-migration.ts';

const root = new URL('../../migrations/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json',root),'utf8')) as {name:string;sha256:string}[];
const files = manifest.map(f => ({name:f.name,checksum:f.sha256,sql:readFileSync(new URL(f.name,root),'utf8')}));
const previous = files.slice(0,72);
const trip = files[72]!;
const intake = files[73]!;
const selective = [...previous.slice(0,67), ...previous.slice(70)];

it.each([['complete',previous],['selective',selective]] as const)('adds only the trip schema to the %s predecessor',(_,rows) => {
  expect(individualTripUpgradePlan(files,rows)).toEqual({installed:false,trip});
  expect(individualTripUpgradePlan(files,[...rows,trip])).toEqual({installed:true,trip});
  expect(individualTripUpgradePlan(files.slice(0,73),rows)).toEqual({installed:false,trip});
  expect(individualTripIntakeUpgradePlan(files,[...rows,trip])).toEqual({installed:false,trip:intake});
  expect(individualTripIntakeUpgradePlan(files,[...rows,trip,intake])).toEqual({installed:true,trip:intake});
  expect(fishingRecognitionUpgradePlan(files,[...rows,trip,intake])).toEqual({installed:false,trip:files[74]});
  expect(fishingRecognitionUpgradePlan(files,[...rows,trip,intake,files[74]!])).toEqual({installed:true,trip:files[74]});
  const recognition=files[74]!, sms=files[75]!;
  expect(fishingSmsUpgradePlan(files,[...rows,trip,intake,recognition])).toEqual({installed:false,trip:sms});
  expect(fishingSmsUpgradePlan(files,[...rows,trip,intake,recognition,sms])).toEqual({installed:true,trip:sms});
  const interest=files[76]!;
  expect(fishingInterestUpgradePlan(files,[...rows,trip,intake,recognition,sms])).toEqual({installed:false,trip:interest});
  expect(fishingInterestUpgradePlan(files,[...rows,trip,intake,recognition,sms,interest])).toEqual({installed:true,trip:interest});
  expect(()=>fishingInterestUpgradePlan(files,[...rows,trip,intake,recognition])).toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
  expect(()=>fishingSmsUpgradePlan(files,[...rows,trip,intake])).toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
  expect(()=>fishingRecognitionUpgradePlan(files,[...rows,trip])).toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
  expect(()=>individualTripIntakeUpgradePlan(files,rows)).toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
});
it('rejects alternate source, partial ledgers, repeated or altered migration records',() => {
  for (const rows of [previous.slice(1),selective.slice(0,-1),[...selective,trip,trip],[...previous,{...trip,checksum:'0'.repeat(64)}]]) {
    expect(()=>individualTripUpgradePlan(files,rows)).toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
  }
  for (const index of [0,67,69,71,72,73,74,75,76]) {
    const sql = files[index]!.sql+'\n-- changed';
    for (const checksum of [files[index]!.checksum,createHash('sha256').update(sql).digest('hex')]) {
      expect(()=>individualTripUpgradePlan(files.map((f,i)=>i===index?{...f,sql,checksum}:f),previous)).toThrow('TRIP_SCHEMA_SOURCE_MISMATCH');
      expect(()=>individualTripIntakeUpgradePlan(files.map((f,i)=>i===index?{...f,sql,checksum}:f),[...previous,trip])).toThrow('TRIP_SCHEMA_SOURCE_MISMATCH');
    }
  }
  expect(()=>individualTripUpgradePlan(previous,previous)).toThrow('TRIP_SCHEMA_SOURCE_MISMATCH');
  expect(()=>individualTripIntakeUpgradePlan(files.slice(0,73),[...previous,trip])).toThrow('TRIP_SCHEMA_SOURCE_MISMATCH');
  for(const rows of [[...selective,intake],[...selective,trip,intake,intake],[...selective,trip,{...intake,checksum:'0'.repeat(64)}],
    [...selective,{...trip,checksum:'0'.repeat(64)}], [...selective,trip,{name:'0154_unknown.sql',checksum:intake.checksum}]]) {
    expect(()=>fishingRecognitionUpgradePlan(files,rows)).toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
    expect(()=>individualTripIntakeUpgradePlan(files,rows)).toThrow('TRIP_SCHEMA_HISTORY_MISMATCH');
  }
});
