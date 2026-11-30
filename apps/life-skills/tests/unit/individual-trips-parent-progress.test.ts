import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import type {TripGroupSummary} from '../../src/features/individual-trips/contract.ts';
import {ParentGroupProgress} from '../../src/features/individual-trips/parent-group-progress.tsx';
const plan:TripGroupSummary={departureId:'synthetic',date:'2027-01-10',kind:'local',title:'Synthetic planning group',status:'draft',departureAt:'2027-01-10T13:00:00Z',returnAt:'2027-01-10T21:00:00Z',fishingStartAt:'2027-01-10T14:00:00Z',fishingEndAt:'2027-01-10T20:00:00Z',interestedChildren:7,capacityVerified:false,paidPlaces:null,minimumPaid:null,placesNeeded:null,remainingActivityPlaces:null,remainingTransportPlaces:null,remainingPlaces:null,offerable:false,meetings:[]};
describe('parent group progress communicates real readiness',()=>{
 for(const locale of ['en','he'] as const)it(`${locale}: keeps real interest visible while unverified capacity and minimum remain pending`,()=>{
  for(const compact of [true,false]){const html=renderToStaticMarkup(createElement(ParentGroupProgress,{group:plan,locale,compact}));expect(html).toContain('7');expect(html).toContain(locale==='en'?'pending verification':'ממתינים לאימות');expect(html).not.toContain('data-metric="paid"');expect(html).not.toContain('data-metric="capacity"');expect(html).not.toContain('3/8');}
  const ready=renderToStaticMarkup(createElement(ParentGroupProgress,{group:{...plan,capacityVerified:true,offerable:true,paidPlaces:3,minimumPaid:8,placesNeeded:5,remainingActivityPlaces:6,remainingTransportPlaces:0,remainingPlaces:0},locale}));expect(ready).toContain('data-metric="paid"');expect(ready).toContain('data-metric="capacity"');expect(ready).not.toContain(locale==='en'?'pending verification':'ממתינים לאימות');
 });
});
