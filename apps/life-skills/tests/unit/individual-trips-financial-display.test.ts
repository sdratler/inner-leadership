import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import type {TripOffer,TripQuoteChild} from '../../src/features/individual-trips/contract.ts';
import {ParentInvoiceMismatchNotice,ParentPurchaseBalance} from '../../src/features/individual-trips/parent-financial-display.tsx';
import {OwnerCancellationException} from '../../src/features/individual-trips/owner-cancellation-exception.tsx';
const invoice:NonNullable<TripOffer['invoice']>={id:'in_synthetic',url:'',amountMinor:40000,verifiedRemainingMinor:40000,customerId:'cus_synthetic',customerEmailBlind:'a'.repeat(64),status:'open',allPaymentsReconciled:false};
describe('actual parent financial display',()=>{
 for(const locale of ['en','he'] as const)for(const weekly of [true,false])it(`${locale} ${weekly?'week':'single'} quote becomes a due balance only after acceptance and warns on stale hosted invoices`,()=>{
  const quote=renderToStaticMarkup(createElement(ParentPurchaseBalance,{accepted:false,weekly,amount:'$400.00',locale}));expect(quote).toContain(locale==='en'?'acceptance needed':'נדרשת קבלה');expect(quote).not.toContain(locale==='en'?'balance due':'יתרה לתשלום');
  const accepted=renderToStaticMarkup(createElement(ParentPurchaseBalance,{accepted:true,weekly,amount:'$400.00',locale}));expect(locale==='en'?accepted.toLowerCase():accepted).toContain(locale==='en'?'balance due':'יתרה לתשלום');
  const stale=renderToStaticMarkup(createElement(ParentInvoiceMismatchNotice,{invoice,dueMinor:30000,locale}));expect(stale).toContain(locale==='en'?'earlier email link':'קישור שכבר נשלח');expect(renderToStaticMarkup(createElement(ParentInvoiceMismatchNotice,{invoice,dueMinor:40000,locale}))).toBe('');
 });
 it('keeps a nonanchor component owner exception reachable without opening payment or delivery controls',()=>{
  const child:TripQuoteChild={childId:'synthetic-child',childName:'Synthetic second-day child',requestGroupIds:[],requestGroupSelections:[],amountMinor:10000,status:'reconciliation_required',cancellationReceivedAt:'2026-11-30T18:00:00Z',cancellationReason:'owner',cancellationFinalizedAt:null,creditRestoredMinor:0};
  const offer={id:'nonanchor-day-2',children:[child]},t=(en:string)=>en;
  const html=renderToStaticMarkup(createElement(OwnerCancellationException,{offer,t,disabled:false,onError:()=>{},onResolve:async()=>{}}));expect(html).toContain('Resolve cancellation exception');expect(html).toContain('Synthetic second-day child');expect(html).not.toContain('Record cash');expect(html).not.toContain('manual delivery');
  expect(renderToStaticMarkup(createElement(OwnerCancellationException,{offer:{...offer,children:[{...child,status:'cancelled',cancellationFinalizedAt:'2026-11-30T18:01:00Z'}]},t,disabled:false,onError:()=>{},onResolve:async()=>{}}))).toBe('');
 });
});
