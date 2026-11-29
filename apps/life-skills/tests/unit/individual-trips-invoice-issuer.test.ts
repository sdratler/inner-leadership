import {beforeEach,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {StripeTripInvoiceIssuer,type TripInvoiceOrder} from '../../src/features/individual-trips/invoice-issuer.ts';
const admission={accountId:'acct_synthetic',livemode:false,restrictedKey:'rk_test_SyntheticOnlyNoCredential'};
const order=():TripInvoiceOrder=>({id:'11111111-1111-4111-8111-111111111111',workspaceId:'22222222-2222-4222-8222-222222222222',
  householdId:'33333333-3333-4333-8333-333333333333',offerId:'44444444-4444-4444-8444-444444444444',quoteId:'55555555-5555-4555-8555-555555555555',
  email:'synthetic@example.invalid',dueAt:new Date(Date.now()+48*3600000).toISOString(),lines:[{description:'Synthetic trip one',amountMinor:15000},{description:'Synthetic sibling',amountMinor:10000}]});
type Call={path:string;method:string;key:string|null;body:URLSearchParams;redirect:RequestRedirect|undefined};
function fixture(){
  const calls:Call[]=[],cached=new Map<string,{path:string;body:string;value:unknown}>();
  const state={sends:0,customers:0,invoices:0,finalizes:0,failPath:'',
    reply:(_path:string,_method:string,value:unknown):unknown=>value,
    invoice:{id:'in_synthetic',object:'invoice',livemode:false,currency:'usd',customer:'cus_synthetic',customer_email:'synthetic@example.invalid',
      status:'draft',collection_method:'send_invoice',amount_due:0,amount_paid:0,amount_remaining:0,amount_paid_off_stripe:0,total:0,starting_balance:0,
      auto_advance:false,due_date:0,hosted_invoice_url:null as string|null,metadata:{} as Record<string,string>},
    lines:[] as {object:string;amount:number;currency:string;description:string;metadata:Record<string,string>}[]};
  const tags=(body:URLSearchParams)=>Object.fromEntries([...body].filter(([k])=>k.startsWith('metadata[')).map(([k,v])=>[k.slice(9,-1),v]));
  const request=vi.fn<typeof fetch>(async(url,options)=>{
    const u=new URL(String(url)),path=u.pathname.slice(4),method=options?.method??'GET',body=new URLSearchParams(String(options?.body??'')),headers=new Headers(options?.headers),key=headers.get('Idempotency-Key');
    calls.push({path,method,key,body,redirect:options?.redirect});
    if(path===state.failPath)throw Error('Synthetic transport error with private provider details');
    if(method==='POST'&&key&&cached.has(key)){
      const prior=cached.get(key)!;
      return new Response(JSON.stringify(prior.body===body.toString()&&prior.path===path?prior.value:{error:'idempotency conflict'}),{status:prior.body===body.toString()&&prior.path===path?200:409});
    }
    let value:unknown;
    if(path==='account')value={id:admission.accountId,object:'account'};
    else if(path==='customers'&&method==='POST'){
      state.customers++;value={id:'cus_synthetic',object:'customer',livemode:false,email:body.get('email'),metadata:tags(body)};
    }else if(path==='invoices'&&method==='POST'){
      state.invoices++;state.invoice.metadata=tags(body);state.invoice.due_date=Number(body.get('due_date'));value=state.invoice;
    }else if(path==='invoiceitems'&&method==='POST'){
      const amount=Number(body.get('amount'));
      state.lines.push({object:'line_item',amount,currency:'usd',description:body.get('description')!,metadata:tags(body)});
      state.invoice.total+=amount;state.invoice.amount_due+=amount;state.invoice.amount_remaining+=amount;
      value={id:'ii_synthetic'+state.lines.length,object:'invoiceitem',invoice:body.get('invoice'),customer:body.get('customer'),amount,currency:'usd',livemode:false};
    }else if(path==='invoices/in_synthetic/lines')value={object:'list',has_more:false,data:state.lines};
    else if(path==='invoices/in_synthetic/finalize'&&method==='POST'){
      state.finalizes++;state.invoice.status='open';state.invoice.hosted_invoice_url='https://invoice.stripe.com/i/synthetic';value=state.invoice;
    }else if(path==='invoices/in_synthetic/send'&&method==='POST'){state.sends++;value=state.invoice;}
    else if(path==='invoices/in_synthetic')value=state.invoice;
    else if(path==='invoice_payments')value={object:'list',has_more:false,data:[]};
    else throw Error('Unexpected synthetic request');
    value=JSON.parse(JSON.stringify(state.reply(path,method,value)));
    if(method==='POST'&&key)cached.set(key,{path,body:body.toString(),value});
    return new Response(JSON.stringify(value),{status:200});
  });
  return {issuer:new StripeTripInvoiceIssuer(admission,request),request,state,calls};
}
beforeEach(()=>vi.restoreAllMocks());
it('issues exactly the explicit lines without sending, collecting, tax exemption or unpinned pending items',async()=>{
  const f=fixture(),input=Object.freeze({...order(),lines:Object.freeze(order().lines)}) as TripInvoiceOrder;
  const before=JSON.stringify(input),invoice=await f.issuer.issue(input);
  expect(JSON.stringify(input)).toBe(before);expect(invoice).toMatchObject({id:'in_synthetic',status:'open',total:25000,amount_remaining:25000,livemode:false});
  expect(f.state).toMatchObject({customers:1,invoices:1,finalizes:1,sends:0});
  const create=f.calls.find(c=>c.path==='invoices'&&c.method==='POST')!;
  expect(Object.fromEntries(create.body)).toMatchObject({collection_method:'send_invoice',auto_advance:'false',pending_invoice_items_behavior:'exclude','automatic_tax[enabled]':'false'});
  for(const item of f.calls.filter(c=>c.path==='invoiceitems'))expect(Object.fromEntries(item.body)).toMatchObject({invoice:'in_synthetic',customer:'cus_synthetic',currency:'usd'});
  expect(f.calls.every(c=>c.redirect==='error')).toBe(true);
  expect(f.calls.filter(c=>c.method==='POST').every(c=>!!c.key&&c.key.length<255&&!c.key.includes(input.email))).toBe(true);
  expect(f.calls.some(c=>/\/send$|\/pay$|payment_intents|subscriptions/.test(c.path))).toBe(false);
});
it('replays the same per-order/per-step keys across new adapter instances without extra invoice, line or send effects',async()=>{
  const f=fixture(),input=order(),a=await f.issuer.issue(input),b=await new StripeTripInvoiceIssuer(admission,f.request).issue(input);
  expect(b).toEqual(a);expect(f.state).toMatchObject({customers:1,invoices:1,finalizes:1,sends:0});expect(f.state.lines).toHaveLength(2);
  await f.issuer.send(a.id,input.id);await new StripeTripInvoiceIssuer(admission,f.request).send(a.id,input.id);
  expect(f.state.sends).toBe(1);
  const sends=f.calls.filter(c=>c.path.endsWith('/send'));expect(sends).toHaveLength(2);expect(sends[0]!.key).toBe(sends[1]!.key);
});
it('denies the wrong account binding before any creation without requiring account-balance permission',async()=>{
  const f=fixture();f.state.reply=(p,_m,value)=>p==='account'?{object:'account',id:'acct_other'}:value;
  await expect(f.issuer.issue(order())).rejects.toMatchObject({code:'UNAVAILABLE'});
  expect(f.calls.some(c=>c.method==='POST')).toBe(false);
});
it('checks returned customer mode before creating an invoice',async()=>{
  const f=fixture();f.state.reply=(p,_m,value)=>p==='customers'?{...value as object,livemode:true}:value;
  await expect(f.issuer.issue(order())).rejects.toMatchObject({code:'CONFLICT'});
  expect(f.state.invoices).toBe(0);expect(f.calls.some(c=>c.path==='balance')).toBe(false);
});
it('rejects malformed orders, stale deadlines and zero/overflow money before contacting Stripe',async()=>{
  const f=fixture(),input=order();
  for(const invalid of [{...input,email:'not-email'},{...input,id:'bad'},{...input,dueAt:'2000-01-01T00:00:00Z'},
    {...input,lines:[{description:'Synthetic',amountMinor:0}]},{...input,lines:[{description:'Synthetic',amountMinor:100_000_000},{description:'Synthetic',amountMinor:1}]}])
    await expect(f.issuer.issue(invalid)).rejects.toMatchObject({code:'INVALID_REQUEST'});
  expect(f.calls).toHaveLength(0);
  expect(()=>new StripeTripInvoiceIssuer({...admission,restrictedKey:'rk_live_SyntheticWrongMode'})).toThrow();
});
it.each(['customer','lines','total'])('rejects unexpected %s before finalization',async(kind)=>{
  const f=fixture();f.state.reply=(path,_method,value)=>{
    if(kind==='customer'&&path==='customers')return{...value as object,email:'other@example.invalid'};
    if(kind==='lines'&&path.endsWith('/lines'))return{object:'list',has_more:true,data:[]};
    if(kind==='total'&&path==='invoices/in_synthetic')return{...value as object,total:1};
    return value;
  };
  await expect(f.issuer.issue(order())).rejects.toMatchObject({code:'CONFLICT'});expect(f.state.finalizes).toBe(0);expect(f.state.sends).toBe(0);
});
it.each(['order','amount','recipient','status','host'])('freshly rechecks %s before a send',async(kind)=>{
  const f=fixture(),input=order();await f.issuer.issue(input);
  if(kind==='order')f.state.invoice.metadata.fishing_order_id='66666666-6666-4666-8666-666666666666';
  if(kind==='amount')f.state.invoice.metadata.fishing_total_minor='1';
  if(kind==='recipient')f.state.invoice.customer_email='other@example.invalid';
  if(kind==='status')f.state.invoice.status='paid';
  if(kind==='host')f.state.invoice.hosted_invoice_url='https://attacker.invalid/invoice';
  await expect(f.issuer.send('in_synthetic',input.id)).rejects.toThrow();expect(f.state.sends).toBe(0);
});
it('treats an uncertain finalization/send as failure without an internal retry or provider body disclosure',async()=>{
  const f=fixture();f.state.failPath='invoices/in_synthetic/finalize';
  await expect(f.issuer.issue(order())).rejects.toMatchObject({code:'UNAVAILABLE',message:'UNAVAILABLE'});
  expect(f.calls.filter(c=>c.path===f.state.failPath)).toHaveLength(1);expect(f.state.sends).toBe(0);
});
it('does not mistake metadata key order for a different attached invoice',async()=>{
  const f=fixture(),input=order();await f.issuer.issue(input);let reverse=false;
  f.state.reply=(path,_method,value)=>{
    if(path!=='invoices/in_synthetic')return value;
    reverse=!reverse;return{...value as object,metadata:Object.fromEntries(reverse?Object.entries(f.state.invoice.metadata).reverse():Object.entries(f.state.invoice.metadata))};
  };
  await f.issuer.send('in_synthetic',input.id);expect(f.state.sends).toBe(1);
});
it('does not automatically retry an uncertain send',async()=>{
  const f=fixture(),input=order();await f.issuer.issue(input);f.state.failPath='invoices/in_synthetic/send';
  await expect(f.issuer.send('in_synthetic',input.id)).rejects.toMatchObject({code:'UNAVAILABLE'});
  expect(f.calls.filter(c=>c.path===f.state.failPath)).toHaveLength(1);
});
