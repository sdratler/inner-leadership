import {expect,it} from 'vitest';
import {calculateOutingScenario} from '../../src/features/individual-trips/trip-scenario.ts';

const assumptions={nonpayingChildren:1,fixedCostMinor:35000,costPerChildMinor:1500,feeBasisPoints:330,feePerTransactionMinor:30};
it('counts sibling fares separately, expenses all attending children, and charges the actual number of transactions',()=>{
  expect(calculateOutingScenario({...assumptions,firstChildren:9,secondChildren:0,transactions:9})).toEqual({
    grossMinor:135000,feeMinor:4725,expensesMinor:54725,contributionMinor:80275});
  expect(calculateOutingScenario({...assumptions,firstChildren:7,secondChildren:2,transactions:7})).toEqual({
    grossMinor:125000,feeMinor:4335,expensesMinor:54335,contributionMinor:70665});
  expect(calculateOutingScenario({...assumptions,firstChildren:9,secondChildren:1,transactions:9})).toBeNull();
  expect(calculateOutingScenario({...assumptions,firstChildren:0,secondChildren:1,transactions:1})).toBeNull();
});
