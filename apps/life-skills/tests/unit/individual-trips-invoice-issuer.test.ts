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
    invoiceGetStatus:200,missingCode:'resource_missing',invoiceDeleted:false,listHasMore:false,listExtra:false,listEmpty:false,listCalls:0,
    customer:{id:'cus_synthetic',object:'customer',livemode:false,email:'synthetic@example.invalid',metadata:{} as Record<string,string>},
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
    if(path==='invoices/in_synthetic'&&method==='GET'&&state.invoiceGetStatus!==200)return new Response(JSON.stringify({error:{type:'invalid_request_error',code:state.missingCode}}),{status:state.invoiceGetStatus});
    if(method==='POST'&&key&&cached.has(key)){
      const prior=cached.get(key)!;
      return new Response(JSON.stringify(prior.body===body.toString()&&prior.path===path?prior.value:{error:'idempotency conflict'}),{status:prior.body===body.toString()&&prior.path===path?200:409});
    }
    let value:unknown;
    if(path==='account')value={id:admission.accountId,object:'account'};
    else if(path==='customers'&&method==='POST'){
      state.customers++;state.customer.email=body.get('email')!;state.customer.metadata=tags(body);value=state.customer;
    }else if(path==='customers/cus_synthetic')value=state.customer;
    else if(path==='invoices'&&method==='GET'){
      state.listCalls++;expect(u.searchParams.get('customer')).toBe('cus_synthetic');expect(u.searchParams.get('limit')).toBe('2');
      value={object:'list',has_more:state.listHasMore,data:state.listEmpty||state.invoices===0?[]:state.listExtra?[state.invoice,{...state.invoice,id:'in_other'}]:[state.invoice]};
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
    else if(path==='invoices/in_synthetic')value=state.invoiceDeleted?{id:state.invoice.id,object:'invoice',deleted:true}:state.invoice;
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
it('awaits durable customer and invoice checkpoints before the next provider write',async()=>{
  const f=fixture(),seen:string[]=[];let customerReady!:()=>void,invoiceReady!:()=>void;
  const customerGate=new Promise<void>(resolve=>{customerReady=resolve;}),invoiceGate=new Promise<void>(resolve=>{invoiceReady=resolve;});
  const issuing=f.issuer.issue(order(),async(stage,id)=>{seen.push(stage+':'+id);await(stage==='customer'?customerGate:invoiceGate);});
  await vi.waitFor(()=>expect(seen).toEqual(['customer:cus_synthetic']));
  expect(f.state.invoices).toBe(0);customerReady();
  await vi.waitFor(()=>expect(seen).toEqual(['customer:cus_synthetic','invoice:in_synthetic']));
  expect(f.state.lines).toHaveLength(0);expect(f.state.finalizes).toBe(0);invoiceReady();
  await expect(issuing).resolves.toMatchObject({id:'in_synthetic'});
});
it('does not create an invoice after a failed customer checkpoint and can prove authoritative absence after the replay window',async()=>{
  const f=fixture(),input=order();
  await expect(f.issuer.issue(input,async stage=>{if(stage==='customer')throw Error('native checkpoint unavailable');})).rejects.toThrow('native checkpoint unavailable');
  expect(f.state.customers).toBe(1);expect(f.state.invoices).toBe(0);
  const before=f.calls.length;vi.spyOn(Date,'now').mockReturnValue(Date.now()+3*86400000);
  await expect(f.issuer.recover(input,'cus_synthetic')).resolves.toEqual({status:'none'});
  expect(f.calls.slice(before).every(c=>c.method==='GET'&&!c.path.includes('search'))).toBe(true);
});
it('keeps a checkpointed interrupted draft unresolved, with its verified ID and no lines, finalize or send during recovery',async()=>{
  const f=fixture(),input=order();
  await expect(f.issuer.issue(input,async stage=>{if(stage==='invoice')throw Error('native checkpoint unavailable');})).rejects.toThrow();
  expect(f.state.lines).toHaveLength(0);expect(f.state.finalizes).toBe(0);
  const before=f.calls.length;
  await expect(f.issuer.recover(input,'cus_synthetic')).resolves.toEqual({status:'draft',invoiceId:'in_synthetic'});
  await expect(f.issuer.recover(input,'cus_synthetic','in_synthetic')).resolves.toEqual({status:'draft',invoiceId:'in_synthetic'});
  expect(f.calls.slice(before).every(c=>c.method==='GET')).toBe(true);
  expect(f.state.finalizes).toBe(0);expect(f.state.sends).toBe(0);
});
it.each(['open','paid','void','uncollectible'])('recovers the exact %s invoice after23h with immutable order/amount/recipient/lines and no provider writes',async status=>{
  const f=fixture(),input=order();await f.issuer.issue(input);f.state.invoice.status=status;
  if(status==='paid'){f.state.invoice.amount_paid=25000;f.state.invoice.amount_remaining=0;}
  if(status==='void'){f.state.invoice.amount_due=0;f.state.invoice.amount_remaining=0;}
  const before=f.calls.length;vi.spyOn(Date,'now').mockReturnValue(Date.now()+3*86400000);
  await expect(f.issuer.recover(input,'cus_synthetic','in_synthetic')).resolves.toMatchObject({status:'invoice',invoice:{id:'in_synthetic',status,total:25000}});
  expect(f.calls.slice(before).every(c=>c.method==='GET'&&!c.key&&!c.path.includes('search'))).toBe(true);
  expect(f.state.invoices).toBe(1);expect(f.state.sends).toBe(0);
});
it.each(['id','email','mode','order'])('rejects dedicated customer %s drift before listing invoices',async kind=>{
  const f=fixture(),input=order();await f.issuer.issue(input);
  if(kind==='id')f.state.customer.id='cus_other';
  if(kind==='email')f.state.customer.email='other@example.invalid';
  if(kind==='mode')f.state.customer.livemode=true;
  if(kind==='order')f.state.customer.metadata.fishing_order_id='66666666-6666-4666-8666-666666666666';
  await expect(f.issuer.recover(input,'cus_synthetic')).rejects.toMatchObject({code:'CONFLICT'});expect(f.state.listCalls).toBe(0);
});
it.each(['pagination','multiple','id','list-gap','metadata','amount','recipient','line'])('rejects ambiguous or drifted %s invoice evidence',async kind=>{
  const f=fixture(),input=order();await f.issuer.issue(input);
  if(kind==='pagination')f.state.listHasMore=true;
  if(kind==='multiple')f.state.listExtra=true;
  if(kind==='list-gap')f.state.listEmpty=true;
  if(kind==='metadata')f.state.invoice.metadata.fishing_offer_id='66666666-6666-4666-8666-666666666666';
  if(kind==='amount')f.state.invoice.total=1;
  if(kind==='recipient')f.state.invoice.customer_email='other@example.invalid';
  if(kind==='line')f.state.lines[0]!.amount++;
  await expect(f.issuer.recover(input,'cus_synthetic',kind==='id'?'in_other':'in_synthetic')).rejects.toMatchObject({code:'CONFLICT'});
});
it.each(['missing','deleted'])('requires ordinary empty customer listings plus exact %s evidence to close a recorded invoice absence',async kind=>{
  const f=fixture(),input=order();await f.issuer.issue(input);f.state.listEmpty=true;
  if(kind==='missing')f.state.invoiceGetStatus=404;else f.state.invoiceDeleted=true;
  const before=f.calls.length;
  await expect(f.issuer.recover(input,'cus_synthetic','in_synthetic')).resolves.toEqual({status:'none'});
  expect(f.state.listCalls).toBe(2);expect(f.calls.slice(before).every(c=>c.method==='GET')).toBe(true);
});
it.each(['denied','unknown404','appeared'])('does not turn %s evidence into an absent invoice',async kind=>{
  const f=fixture(),input=order();await f.issuer.issue(input);f.state.listEmpty=true;f.state.invoiceGetStatus=404;
  if(kind==='denied')f.state.invoiceGetStatus=403;
  if(kind==='unknown404')f.state.missingCode='not_authoritative';
  if(kind==='appeared')f.state.reply=(path,_method,value)=>path==='invoices'&&f.state.listCalls===2?{object:'list',has_more:false,data:[f.state.invoice]}:value;
  await expect(f.issuer.recover(input,'cus_synthetic','in_synthetic')).rejects.toThrow();
});
