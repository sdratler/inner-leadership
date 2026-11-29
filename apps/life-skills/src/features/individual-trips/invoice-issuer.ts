import 'server-only';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../../lib/errors.ts';
import {StripeTripInvoiceLookup,type InvoiceAdmission,type VerifiedTripInvoice} from './invoice-provider.ts';

export interface TripInvoiceOrder {
  id:string;workspaceId:string;householdId:string;offerId:string;quoteId:string;email:string;dueAt:string;
  lines:{description:string;amountMinor:number}[];
}
export type TripInvoiceCheckpoint=(stage:'customer'|'invoice',id:string)=>Promise<void>;
export type TripInvoiceRecovery={status:'none'}|{status:'draft';invoiceId:string}|{status:'invoice';invoice:VerifiedTripInvoice};
export interface TripInvoiceIssuer {
  issue(order:TripInvoiceOrder,persist?:TripInvoiceCheckpoint):Promise<VerifiedTripInvoice>;
  send(invoiceId:string,orderId:string):Promise<void>;
  recover?(order:TripInvoiceOrder,customerId:string,invoiceId?:string):Promise<TripInvoiceRecovery>;
}
const money=z.number().int().positive().max(100_000_000),metadata=z.record(z.string(),z.string());
const orderSchema=z.strictObject({id:z.uuid(),workspaceId:z.uuid(),householdId:z.uuid(),offerId:z.uuid(),quoteId:z.uuid(),
  email:z.email().max(254).transform(value=>value.trim().toLowerCase()),dueAt:z.iso.datetime(),
  lines:z.array(z.strictObject({description:z.string().trim().min(1).max(500),amountMinor:money})).min(1).max(60)});
const customerSchema=z.object({id:z.string().regex(/^cus_[A-Za-z0-9]+$/),object:z.literal('customer'),livemode:z.boolean(),email:z.email(),metadata});
const invoiceEnvelope=z.object({id:z.string().regex(/^in_[A-Za-z0-9]+$/),object:z.literal('invoice'),livemode:z.boolean(),
  customer:z.string(),currency:z.literal('usd'),total:z.number().int().min(0),status:z.enum(['draft','open','paid','void','uncollectible']),
  auto_advance:z.literal(false),due_date:z.number().int().positive(),metadata});
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const missingInvoice=Symbol('authoritative_invoice_missing');
const sameMetadata=(left:Record<string,string>,right:Record<string,string>)=>Object.keys(left).length===Object.keys(right).length&&Object.entries(left).every(([key,value])=>right[key]===value);
function pins(order:TripInvoiceOrder){
  return{fishing_order_id:order.id,fishing_workspace_id:order.workspaceId,fishing_household_id:order.householdId,
    fishing_offer_id:order.offerId,fishing_quote_id:order.quoteId,fishing_total_minor:String(order.lines.reduce((sum,line)=>sum+line.amountMinor,0)),
    fishing_recipient_sha256:sha(order.email)};
}
function params(values:Record<string,string>,tags:Record<string,string>={}){
  const body=new URLSearchParams(values);
  for(const [key,value] of Object.entries(tags))body.set(`metadata[${key}]`,value);
  return body;
}

/** Explicit, dedicated invoice-write admission. No automatic collection, send,
 * pay, retry, customer lookup by email, or broad mutation port. Native callers
 * persist the exact attachment before send, serialize attempts, and enforce a
 * <23h replay window; Stripe may prune v1 idempotency keys after24h. */
export class StripeTripInvoiceIssuer implements TripInvoiceIssuer {
  private readonly admission:Readonly<InvoiceAdmission>;
  private readonly lookup:StripeTripInvoiceLookup;
  constructor(admission:InvoiceAdmission,private readonly request:typeof fetch=fetch){
    this.admission=Object.freeze({...admission});
    this.lookup=new StripeTripInvoiceLookup(this.admission,request);
  }
  private key(orderId:string,step:string){return 'fishing-invoice-v1:'+sha(this.admission.accountId+':'+orderId)+':'+step;}
  private async api(path:string,body?:URLSearchParams,key?:string,acceptMissingInvoice=false):Promise<unknown>{
    try{
      const response=await this.request('https://api.stripe.com/v1/'+path,{method:body?'POST':'GET',redirect:'error',cache:'no-store',
        headers:{Authorization:'Bearer '+this.admission.restrictedKey,'Stripe-Version':'2026-11-18.endive',
          ...(body?{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':key!}:{})},
        ...(body?{body:body.toString()}:{}),signal:AbortSignal.timeout(12000)});
      const text=await response.text();if(text.length>1_000_000)throw new AppError('UNAVAILABLE');
      const value:unknown=JSON.parse(text);
      if(!response.ok){
        if(acceptMissingInvoice&&!body&&response.status===404&&z.object({error:z.object({type:z.literal('invalid_request_error'),code:z.literal('resource_missing')})}).safeParse(value).success)return missingInvoice;
        throw new AppError('UNAVAILABLE');
      }
      return value;
    }catch{throw new AppError('UNAVAILABLE');} // Do not disclose provider bodies, recipients or keys.
  }
  private async account(){
    const account=z.object({id:z.string(),object:z.literal('account')}).safeParse(await this.api('account'));
    if(!account.success||account.data.id!==this.admission.accountId)throw new AppError('UNAVAILABLE');
  }
  private envelope(value:unknown,order:TripInvoiceOrder,customerId:string,status:'draft'|'open'|'either'|'any'){
    const parsed=invoiceEnvelope.safeParse(value),expected=pins(order);
    if(!parsed.success||parsed.data.livemode!==this.admission.livemode||parsed.data.customer!==customerId||(status!=='any'&&(status==='either'?!['draft','open'].includes(parsed.data.status):parsed.data.status!==status))
        ||parsed.data.due_date!==Math.floor(Date.parse(order.dueAt)/1000)
        ||Object.entries(expected).some(([key,value])=>parsed.data.metadata[key]!==value))throw new AppError('CONFLICT');
    return parsed.data;
  }
  private async lines(invoiceId:string,order:TripInvoiceOrder){
    const list=z.object({object:z.literal('list'),has_more:z.literal(false),data:z.array(z.object({object:z.literal('line_item'),
      amount:money,currency:z.literal('usd'),description:z.string(),metadata})).max(60)}).safeParse(await this.api('invoices/'+invoiceId+'/lines?limit=100'));
    if(!list.success||list.data.data.length!==order.lines.length)throw new AppError('CONFLICT');
    const seen=new Set<number>();
    for(const line of list.data.data){
      const index=Number(line.metadata.fishing_line_index),expected=order.lines[index];
      if(!Number.isInteger(index)||seen.has(index)||!expected||line.metadata.fishing_order_id!==order.id
          ||line.amount!==expected.amountMinor||line.description!==expected.description)throw new AppError('CONFLICT');
      seen.add(index);
    }
  }
  private open(invoice:VerifiedTripInvoice,orderId:string){
    const total=Number(invoice.metadata.fishing_total_minor);
    if(invoice.metadata.fishing_order_id!==orderId||!Number.isSafeInteger(total)||total<1||total>100_000_000
        ||String(total)!==invoice.metadata.fishing_total_minor||invoice.total!==total||invoice.amount_due!==total||invoice.amount_remaining!==total
        ||invoice.amount_paid!==0||invoice.amount_paid_off_stripe!==0||invoice.status!=='open'||!invoice.hosted_invoice_url
        ||invoice.metadata.fishing_recipient_sha256!==sha(invoice.customer_email.trim().toLowerCase())
        ||invoice.payments.some(payment=>payment.status==='paid'))throw new AppError('CONFLICT');
    let hosted:URL;
    try{hosted=new URL(invoice.hosted_invoice_url);}catch{throw new AppError('CONFLICT');}
    if(hosted.protocol!=='https:'||hosted.hostname!=='invoice.stripe.com'||hosted.port||hosted.username||hosted.password)throw new AppError('CONFLICT');
  }
  async issue(input:TripInvoiceOrder,persist?:TripInvoiceCheckpoint):Promise<VerifiedTripInvoice>{
    const parsed=orderSchema.safeParse(input);
    if(!parsed.success)throw new AppError('INVALID_REQUEST');
    const order=parsed.data,tags=pins(order),total=Number(tags.fishing_total_minor);
    if(total>100_000_000||Math.floor(Date.parse(order.dueAt)/1000)<=Math.floor(Date.now()/1000))throw new AppError('INVALID_REQUEST');
    await this.account();
    const customer=customerSchema.safeParse(await this.api('customers',params({email:order.email,description:'Fishing Academy trip order'},tags),this.key(order.id,'customer')));
    if(!customer.success||customer.data.livemode!==this.admission.livemode||customer.data.email.trim().toLowerCase()!==order.email
        ||Object.entries(tags).some(([key,value])=>customer.data.metadata[key]!==value))throw new AppError('CONFLICT');
    await persist?.('customer',customer.data.id);
    const created=this.envelope(await this.api('invoices',params({customer:customer.data.id,currency:'usd',collection_method:'send_invoice',
      auto_advance:'false','automatic_tax[enabled]':'false',pending_invoice_items_behavior:'exclude',due_date:String(Math.floor(Date.parse(order.dueAt)/1000)),
      description:'Fishing Academy trip order '+order.id},tags),this.key(order.id,'invoice')),order,customer.data.id,'draft');
    await persist?.('invoice',created.id);
    for(const [index,line] of order.lines.entries()){
      const item=z.object({id:z.string().regex(/^ii_[A-Za-z0-9]+$/),object:z.literal('invoiceitem'),invoice:z.literal(created.id),customer:z.literal(customer.data.id),
        livemode:z.literal(this.admission.livemode),currency:z.literal('usd'),amount:z.literal(line.amountMinor)}).safeParse(
        await this.api('invoiceitems',params({invoice:created.id,customer:customer.data.id,currency:'usd',amount:String(line.amountMinor),description:line.description},
          {fishing_order_id:order.id,fishing_line_index:String(index)}),this.key(order.id,'line-'+index)));
      if(!item.success)throw new AppError('CONFLICT');
    }
    const draft=this.envelope(await this.api('invoices/'+created.id),order,customer.data.id,'either');
    if(draft.total!==total)throw new AppError('CONFLICT');
    await this.lines(created.id,order);
    const finalized=draft.status==='open'?draft:this.envelope(await this.api('invoices/'+created.id+'/finalize',params({auto_advance:'false'}),this.key(order.id,'finalize')),order,customer.data.id,'open');
    if(finalized.id!==created.id||finalized.total!==total)throw new AppError('CONFLICT');
    const invoice=await this.lookup.lookup(created.id);
    this.open(invoice,order.id);
    if(invoice.customer!==customer.data.id||Object.entries(tags).some(([key,value])=>invoice.metadata[key]!==value))throw new AppError('CONFLICT');
    return invoice;
  }
  /** Ordinary customer listing, not eventually consistent metadata search.
   * Recovery never creates, completes, deletes, sends or pays an invoice. A
   * draft is unresolved even when all its lines happen to be complete. */
  async recover(input:TripInvoiceOrder,customerId:string,invoiceId?:string):Promise<TripInvoiceRecovery>{
    const parsed=orderSchema.safeParse(input);
    if(!parsed.success||!/^cus_[A-Za-z0-9]{1,200}$/.test(customerId)||(invoiceId!==undefined&&!/^in_[A-Za-z0-9]{1,200}$/.test(invoiceId)))throw new AppError('INVALID_REQUEST');
    const order=parsed.data,tags=pins(order),total=Number(tags.fishing_total_minor);
    if(total>100_000_000)throw new AppError('INVALID_REQUEST');
    await this.account();
    const customer=customerSchema.safeParse(await this.api('customers/'+customerId));
    if(!customer.success||customer.data.id!==customerId||customer.data.livemode!==this.admission.livemode
        ||customer.data.email.trim().toLowerCase()!==order.email||Object.entries(tags).some(([key,value])=>customer.data.metadata[key]!==value))throw new AppError('CONFLICT');
    const list=async()=>{
      const result=z.object({object:z.literal('list'),has_more:z.literal(false),data:z.array(z.object({id:z.string().regex(/^in_[A-Za-z0-9]+$/),object:z.literal('invoice'),customer:z.literal(customerId),livemode:z.literal(this.admission.livemode)})).max(1)})
        .safeParse(await this.api('invoices?customer='+customerId+'&limit=2'));
      if(!result.success)throw new AppError('CONFLICT');
      return result.data.data[0]?.id;
    };
    const listed=await list();
    if(!listed){
      if(invoiceId){
        const evidence=await this.api('invoices/'+invoiceId,undefined,undefined,true);
        const deleted=z.object({id:z.literal(invoiceId),object:z.literal('invoice'),deleted:z.literal(true)}).safeParse(evidence);
        if(evidence!==missingInvoice&&!deleted.success)throw new AppError('CONFLICT');
      }
      if(await list())throw new AppError('CONFLICT');
      return{status:'none'};
    }
    if(invoiceId!==undefined&&listed!==invoiceId)throw new AppError('CONFLICT');
    const raw=await this.api('invoices/'+listed),candidate=this.envelope(raw,order,customerId,'any');
    if(candidate.id!==listed||!z.object({collection_method:z.literal('send_invoice')}).safeParse(raw).success)throw new AppError('CONFLICT');
    if(candidate.status==='draft'){
      if(await list()!==listed)throw new AppError('CONFLICT');
      return{status:'draft',invoiceId:listed};
    }
    if(candidate.total!==total)throw new AppError('CONFLICT');
    await this.lines(listed,order);
    const invoice=await this.lookup.lookup(listed);
    if(invoice.status==='draft'||invoice.customer!==customerId||invoice.customer_email.trim().toLowerCase()!==order.email||invoice.total!==total
        ||Object.entries(tags).some(([key,value])=>invoice.metadata[key]!==value))throw new AppError('CONFLICT');
    if(await list()!==listed)throw new AppError('CONFLICT');
    return{status:'invoice',invoice};
  }
  async send(invoiceId:string,orderId:string):Promise<void>{
    if(!/^in_[A-Za-z0-9]+$/.test(invoiceId)||!z.uuid().safeParse(orderId).success)throw new AppError('INVALID_REQUEST');
    await this.account();
    const invoice=await this.lookup.lookup(invoiceId);
    this.open(invoice,orderId);
    const envelope=invoiceEnvelope.safeParse(await this.api('invoices/'+invoiceId));
    if(!envelope.success||envelope.data.id!==invoiceId||envelope.data.status!=='open'||envelope.data.livemode!==this.admission.livemode
        ||envelope.data.customer!==invoice.customer||envelope.data.total!==invoice.total||!sameMetadata(envelope.data.metadata,invoice.metadata))throw new AppError('CONFLICT');
    const sent=invoiceEnvelope.safeParse(await this.api('invoices/'+invoiceId+'/send',params({}),this.key(orderId,'send')));
    if(!sent.success||sent.data.id!==invoiceId||sent.data.status!=='open'||sent.data.livemode!==this.admission.livemode
        ||sent.data.customer!==invoice.customer||sent.data.total!==invoice.total||!sameMetadata(sent.data.metadata,invoice.metadata))throw new AppError('CONFLICT');
  }
}
