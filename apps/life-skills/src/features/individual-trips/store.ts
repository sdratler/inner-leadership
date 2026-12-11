import 'server-only';
import { createHash,createHmac,randomUUID } from 'node:crypto';
import { AppError } from '../../lib/errors.ts';
import { seal,unseal } from '../identity/crypto.ts';
import { freshActor,lockWorkspace } from '../identity/data.ts';
import { one,type IdentityStore,type SqlSession } from '../identity/store.ts';
import type { IdentityConfig } from '../identity/config.ts';
import type { Actor,IdentityClock } from '../identity/types.ts';
import { TRIP_VERSION,tripCommandSchema,isInternalTripCommand,currentTripWhatsAppConsent,normalizeTripPhone,type TripOwnerContact,type TripActor,type TripCommand,type TripReply,type TripState } from './contract.ts';
import { initialTripState,applyTripCommand,projectTripState } from './engine.ts';
import type { TripRuntimeConfig } from './config.ts';
import { queueTripOperationalMail,queueTripSettlementMail,type TripSettlementMailGrant,type TripSettlementMailEvent } from './operational-mail.ts';
import { INDIVIDUAL_TRIP_INTAKE_VERSION, individualTripIntakeClaimSchema, individualTripIntakeSchema, type IndividualTripClaim, type IndividualTripIntake } from './intake-contract.ts';
import type { TripHousehold, TripOffer } from './contract.ts';
import type { VerifiedTripInvoice } from './invoice-provider.ts';
import { settlePurchaseInvoice } from './purchase-ledger.ts';
import { paymentAnchor,bundleOffers } from './week-payment.ts';

function stable(value:unknown):string {
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(stable).join(',')+']';
 return '{'+Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([key,v])=>JSON.stringify(key)+':'+stable(v)).join(',')+'}';
}
type StoredState={revision:number;payload:string};
type Membership={householdId:string;state:'active'|'revoked'};
type PendingIntakeRow={operationId:string;payload:string;claimedAt:Date|null};
export type TripNativeGuard=(tx:SqlSession)=>Promise<void>;
export class IndividualTripStore {
 constructor(readonly database:IdentityStore,readonly identity:IdentityConfig,readonly config:TripRuntimeConfig,readonly clock:IdentityClock,private readonly options:{queueMail?:boolean;onCommitted?:(actor:Actor,operationId:string)=>void;onSettlementCommitted?:(grant:TripSettlementMailGrant)=>void}={}){
  if(config.workspaceId!==identity.workspaceId||config.origin!==identity.origin)throw new AppError('UNAVAILABLE');
 }
 private async scope(tx:SqlSession,actor:Actor,enroll=false):Promise<TripActor>{
  if(actor.workspaceId!==this.config.workspaceId)throw new AppError('NOT_FOUND');
  const current=await freshActor(tx,actor,this.clock.now());
  if(!current.emailVerifiedAt||!await one(tx,"SELECT id FROM ls_identity.people WHERE workspace_id=$1 AND id=$2 AND kind='adult'",[actor.workspaceId,current.personId]))throw new AppError('FORBIDDEN');
  if(current.role==='practitioner'){
   if(current.id!==this.config.ownerAccountId)throw new AppError('NOT_FOUND');
   return{accountId:current.id,role:'owner'};
  }
  if(current.role!=='parent')throw new AppError('NOT_FOUND');
  const member=await one<Membership>(tx,'SELECT household_id AS "householdId",state FROM ls_individual_trips.memberships WHERE workspace_id=$1 AND account_id=$2',[actor.workspaceId,current.id]);
  if(member?.state==='revoked'||!member&&!enroll)throw new AppError('NOT_FOUND');
  return{accountId:current.id,role:'parent',...(member?{householdId:member.householdId}:{})};
 }
 /** Resolve a generic sign-in bookmark without reading any family's trip records. */
 async hasFishingFamilyEntry(actor:Actor):Promise<boolean>{
  return this.database.transaction(async tx=>{
   let parent:TripActor;
   try { parent=await this.scope(tx,actor,true); }
   catch(error){ if(error instanceof AppError && (error.code==='NOT_FOUND'||error.code==='FORBIDDEN'))return false; throw error; }
   if(parent.role!=='parent')return false;
   if(parent.householdId)return true;
   return Boolean(await one(tx,`SELECT 1 FROM ls_individual_trips.pending_intakes p
    WHERE workspace_id=$1 AND account_id=$2 AND version=$3 AND claimed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM ls_individual_trips.operations o WHERE o.workspace_id=p.workspace_id AND o.operation_id=p.operation_id AND o.actor_account_id=p.account_id)
    LIMIT 1`,[this.config.workspaceId,parent.accountId,INDIVIDUAL_TRIP_INTAKE_VERSION]));
  });
 }
 private async load(tx:SqlSession):Promise<TripState>{
  const row=await one<StoredState>(tx,'SELECT revision,payload_ciphertext AS payload FROM ls_individual_trips.state WHERE workspace_id=$1 FOR UPDATE',[this.config.workspaceId]);
  if(!row)return initialTripState();
  let state:TripState;
  try{
   const manifest=JSON.parse(unseal(row.payload,`individual-trips:${this.config.workspaceId}:${row.revision}`,this.identity.keyring)) as {format:string;count:number;sha256:string};
   if(manifest.format!=='encrypted-chunks-v1'||!Number.isInteger(manifest.count)||manifest.count<1||manifest.count>256)throw Error('INVALID_MANIFEST');
   const chunks=await tx.query<{index:number;payload:string}>('SELECT chunk_index AS index,payload_ciphertext AS payload FROM ls_individual_trips.state_chunks WHERE workspace_id=$1 AND revision=$2 ORDER BY chunk_index',[this.config.workspaceId,row.revision]);
   if(chunks.length!==manifest.count||chunks.some((chunk,index)=>chunk.index!==index))throw Error('MISSING_CHUNK');
   const bytes=Buffer.concat(chunks.map(chunk=>Buffer.from(unseal(chunk.payload,`trip-chunk:${this.config.workspaceId}:${row.revision}:${chunk.index}`,this.identity.keyring),'base64')));
   if(createHash('sha256').update(bytes).digest('hex')!==manifest.sha256)throw Error('INVALID_DIGEST');
   state=JSON.parse(bytes.toString('utf8')) as TripState;
  }catch{throw new AppError('UNAVAILABLE');}
  if(state.version!==TRIP_VERSION||state.revision!==row.revision||!Array.isArray(state.households)||!Array.isArray(state.offers)||!Array.isArray(state.creditLedger)||!Array.isArray(state.waitlist)||state.weeks!==undefined&&!Array.isArray(state.weeks)||state.weekBundles!==undefined&&!Array.isArray(state.weekBundles))throw new AppError('UNAVAILABLE');
  return state;
 }
 private async eligibleParents(tx:SqlSession):Promise<Set<string>>{
   const parents=await tx.query<{accountId:string;householdId:string}>(`SELECT a.id AS "accountId",m.household_id AS "householdId"
    FROM ls_individual_trips.memberships m JOIN ls_identity.accounts a ON a.workspace_id=m.workspace_id AND a.id=m.account_id
    JOIN ls_identity.account_subjects s ON s.workspace_id=a.workspace_id AND s.account_id=a.id
    JOIN ls_identity.people p ON p.workspace_id=s.workspace_id AND p.id=s.person_id
    WHERE m.workspace_id=$1 AND m.state='active' AND a.role='parent' AND a.state='active' AND a.email_verified_at IS NOT NULL AND p.kind='adult'`,[this.config.workspaceId]);
   return new Set(parents.map(row=>row.accountId+':'+row.householdId));
 }
 async ownerWorkspace(actor:Actor):Promise<{state:TripState;contacts:TripOwnerContact[]}>{
  return this.withScopedState(actor,async (tx,scope,state)=>{
   if(scope.role!=='owner')throw new AppError('NOT_FOUND');
   const eligible=await this.eligibleParents(tx);
   const contacts=state.households.map(family=>{
    const eligibleParent=eligible.has(family.ownerAccountId+':'+family.id);
    return{householdId:family.id,eligibleParent,phoneE164:eligibleParent&&family.profile.contactConsent?normalizeTripPhone(family.profile.phone):null,whatsappAllowed:eligibleParent&&currentTripWhatsAppConsent(family)};
   });
   return{state,contacts};
  });
 }
 async read(actor:Actor,guard?:TripNativeGuard):Promise<ReturnType<typeof projectTripState>>{
  return this.withScopedState(actor,async(_tx,_scope,state)=>state,guard);
 }
 async withScopedState<T>(actor:Actor,task:(tx:SqlSession,scope:TripActor,state:TripState)=>Promise<T>,guard?:TripNativeGuard):Promise<T>{
  return this.database.transaction(async tx=>{
   await lockWorkspace(tx,this.identity.workspaceId);
   const scope=await this.scope(tx,actor);if(guard)await guard(tx);const state=await this.load(tx);
   if(scope.role==='parent'&&!state.households.some(h=>h.id===scope.householdId&&h.ownerAccountId===scope.accountId))throw new AppError('NOT_FOUND');
   const eligible=scope.role==='parent'&&state.departures.some(d=>d.published)?await this.eligibleParents(tx):new Set<string>();
   return task(tx,scope,projectTripState(state,scope,this.clock.now(),eligible));
  });
 }
 private intake(row:PendingIntakeRow,accountId:string):IndividualTripIntake{
  try{
   return individualTripIntakeSchema.parse(JSON.parse(unseal(row.payload,`trip-intake:${this.config.workspaceId}:${accountId}:${row.operationId}:${INDIVIDUAL_TRIP_INTAKE_VERSION}`,this.identity.keyring)));
  }catch{throw new AppError('UNAVAILABLE');}
 }
 async verifiedInvoiceEmail(tx: SqlSession, family: TripHousehold): Promise<string> {
  const workspace = this.config.workspaceId;
  const parent = await one<{ email: string }>(tx, `SELECT a.email_ciphertext AS email FROM ls_identity.accounts a
    JOIN ls_identity.account_subjects s ON s.workspace_id=a.workspace_id AND s.account_id=a.id
    JOIN ls_identity.people p ON p.workspace_id=s.workspace_id AND p.id=s.person_id AND p.kind='adult'
    JOIN ls_individual_trips.memberships m ON m.workspace_id=a.workspace_id AND m.account_id=a.id
    WHERE a.workspace_id=$1 AND a.id=$2 AND a.role='parent' AND a.state='active' AND a.email_verified_at IS NOT NULL
      AND m.household_id=$3 AND m.state='active'`, [workspace, family.ownerAccountId, family.id]);
  if (!parent) throw new AppError('NOT_FOUND');
  return unseal(parent.email, 'email:' + workspace + ':' + family.ownerAccountId, this.identity.keyring);
 }
 /** Only the signed-in family's purchase endpoint calls this. Stripe calls run
  * between these short transactions, never while the workspace is locked. */
 async withFamilyPurchase<T>(actor: Actor, offerId: string, quoteId: string, task:
  (state: TripState, offer: TripOffer, email: string, now: Date) => { changed: boolean; value: T }): Promise<T> {
  return this.withPurchase(actor,offerId,quoteId,'parent',task);
 }
 async withOwnerPurchase<T>(actor: Actor, offerId: string, quoteId: string, task:
  (state: TripState, offer: TripOffer, email: string, now: Date) => { changed: boolean; value: T }): Promise<T> {
  return this.withPurchase(actor,offerId,quoteId,'owner',task);
 }
 private async withPurchase<T>(actor: Actor, offerId: string, quoteId: string, role: 'owner'|'parent', task:
  (state: TripState, offer: TripOffer, email: string, now: Date) => { changed: boolean; value: T }): Promise<T> {
  return this.database.transaction(async tx => {
   await lockWorkspace(tx, this.identity.workspaceId);
   const scope = await this.scope(tx, actor);
   if (scope.role !== role) throw new AppError('NOT_FOUND');
   const state = await this.load(tx);
   const offer = state.offers.find(row => row.id === offerId && row.quoteId === quoteId);
   const family = state.households.find(row => row.id === offer?.householdId);
   if (!family || !offer || (scope.role === 'parent' && (family.id !== scope.householdId || family.ownerAccountId !== scope.accountId))) throw new AppError('NOT_FOUND');
   if (paymentAnchor(state,offer).id!==offer.id) throw new AppError('NOT_FOUND');
   const email = role === 'owner' ? offer.cardOrder?.selection?.email ?? '' : await this.verifiedInvoiceEmail(tx, family);
   const now = this.clock.now(), result = task(state, offer, email, now);
   if (result.changed) {
    family.revision++; state.revision++;
    await this.persist(tx, state, now);
   }
   return result.value;
  });
 }
 /** The signed Stripe event is a wake-up. Only a fresh restricted-key provider
  * lookup may supply financial facts for an already attached Fishing invoice. */
 async settlePurchase(invoice: VerifiedTripInvoice): Promise<void> {
  const grants=await this.database.transaction(async tx => {
   await lockWorkspace(tx, this.identity.workspaceId);
   const state = await this.load(tx);
   const offer = state.offers.find(row => row.invoice?.id === invoice.id && row.cardOrder);
   if (!offer) return [];
   const family = state.households.find(row => row.id === offer.householdId);
   if (!family) throw new AppError('UNAVAILABLE');
   const now = this.clock.now();
   const priorReceipts=new Set(state.receipts.map(row=>row.id)),finalized=new Set(bundleOffers(state,offer).flatMap(component=>component.children.filter(child=>child.cancellationFinalizedAt).map(child=>component.id+':'+child.childId)));
   if (settlePurchaseInvoice(state, offer, invoice, this.config.workspaceId, this.identity.lookupKey, { now, newId: randomUUID })) {
    family.revision++; state.revision++;
    await this.persist(tx, state, now);
    if(this.options.queueMail)return queueTripSettlementMail(tx,{identity:this.identity,tripConfig:this.config,clock:this.clock},state,offer,invoice,
     state.receipts.filter(row=>row.offerId===offer.id&&!priorReceipts.has(row.id)).map(row=>row.id),offer.weekBundleId?[]:offer.children.filter(child=>child.cancellationFinalizedAt&&!finalized.has(offer.id+':'+child.childId)).map(child=>child.childId),
     offer.weekBundleId?bundleOffers(state,offer).flatMap(component=>component.children.filter(child=>child.cancellationFinalizedAt&&!finalized.has(component.id+':'+child.childId)).map(child=>({offerId:component.id,childId:child.childId,finalizedAt:child.cancellationFinalizedAt!}))):undefined);
   }
   return [];
  });
  for(const grant of grants)this.options.onSettlementCommitted?.(grant);
 }
 /** Delivery checks current native state under the sender's original-pool lock;
  * it never fabricates an owner/parent session or executes a domain command. */
 async assertSettlementMail(tx:SqlSession,event:TripSettlementMailEvent):Promise<void>{
  if(event.origin!=='verified-card-settlement-v1'||event.workspaceId!==this.config.workspaceId||event.appOrigin!==this.config.origin)throw new AppError('FORBIDDEN');
  const state=await this.load(tx),family=state.households.find(row=>row.id===event.householdId&&row.ownerAccountId===event.accountId);
  const offer=state.offers.find(row=>row.id===event.offerId&&row.householdId===event.householdId&&row.invoice?.id===event.invoiceId&&row.cardOrder);
  if(!family?.profile.contactConsent||!offer)throw new AppError('FORBIDDEN');
  if(event.kind==='payment'){
   if(!state.receipts.some(row=>row.id===event.receiptId&&row.householdId===family.id&&row.offerId===offer.id&&row.source==='stripe'))throw new AppError('FORBIDDEN');
  }else if(event.kind!=='cancellation'||!event.childIds.length||!offer.invoice?.allPaymentsReconciled||!['paid','void'].includes(offer.invoice.status)||
   (event.cancellationComponents?(!offer.weekBundleId||!event.cancellationComponents.length||event.cancellationComponents.some(reference=>!bundleOffers(state,offer).some(component=>component.id===reference.offerId&&component.children.some(child=>child.childId===reference.childId&&child.cancellationFinalizedAt===reference.finalizedAt)))):
    event.childIds.some(id=>!offer.children.some(child=>child.childId===id&&child.cancellationFinalizedAt))))throw new AppError('FORBIDDEN');
 }
 async pendingIntakes(actor:Actor):Promise<{drafts:{operationId:string;intake:IndividualTripIntake}[];revision:number}>{
  return this.database.transaction(async tx=>{
   await lockWorkspace(tx,this.identity.workspaceId);
   const scope=await this.scope(tx,actor,true);if(scope.role!=='parent')throw new AppError('NOT_FOUND');
   const state=await this.load(tx),family=state.households.find(row=>row.id===scope.householdId&&row.ownerAccountId===scope.accountId);
   if(scope.householdId&&!family)throw new AppError('UNAVAILABLE');
   const rows=await tx.query<PendingIntakeRow>(`SELECT operation_id AS "operationId",payload_ciphertext AS payload,claimed_at AS "claimedAt"
    FROM ls_individual_trips.pending_intakes p WHERE workspace_id=$1 AND account_id=$2 AND version=$3 AND claimed_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM ls_individual_trips.operations o WHERE o.workspace_id=p.workspace_id AND o.operation_id=p.operation_id AND o.actor_account_id=p.account_id)
    ORDER BY created_at,operation_id LIMIT 20`,[this.config.workspaceId,scope.accountId,INDIVIDUAL_TRIP_INTAKE_VERSION]);
   return{drafts:rows.map(row=>({operationId:row.operationId,intake:this.intake(row,scope.accountId)})),revision:family?.revision??0};
  });
 }
 async claimIntake(actor:Actor,raw:IndividualTripClaim):Promise<TripReply>{
  const parsed=individualTripIntakeClaimSchema.safeParse(raw);if(!parsed.success)throw new AppError('INVALID_REQUEST');
  const input=parsed.data,digest=createHmac('sha256',this.identity.lookupKey).update(stable({purpose:'fishing-trip-intake-claim-v1',actor:actor.id,input})).digest('hex');
  const result=await this.database.transaction(async tx=>{
   await lockWorkspace(tx,this.identity.workspaceId);
   let scope=await this.scope(tx,actor,true);if(scope.role!=='parent')throw new AppError('NOT_FOUND');
   const receipt=await one<{actorId:string;digest:string;reply:string}>(tx,'SELECT actor_account_id AS "actorId",request_digest AS digest,reply_ciphertext AS reply FROM ls_individual_trips.operations WHERE workspace_id=$1 AND operation_id=$2',[this.config.workspaceId,input.operationId]);
   if(receipt){
    if(receipt.actorId!==scope.accountId||receipt.digest!==digest)throw new AppError('CONFLICT');
    return{...JSON.parse(unseal(receipt.reply,`trip-operation:${this.config.workspaceId}:${input.operationId}`,this.identity.keyring)) as TripReply,replayed:true};
   }
   const row=await one<PendingIntakeRow>(tx,`SELECT operation_id AS "operationId",payload_ciphertext AS payload,claimed_at AS "claimedAt"
    FROM ls_individual_trips.pending_intakes WHERE workspace_id=$1 AND account_id=$2 AND operation_id=$3 AND version=$4 FOR UPDATE`,[this.config.workspaceId,scope.accountId,input.operationId,INDIVIDUAL_TRIP_INTAKE_VERSION]);
   if(!row)throw new AppError('NOT_FOUND');if(row.claimedAt)throw new AppError('CONFLICT');
   const intake=this.intake(row,scope.accountId),keys=Object.keys(input.childMapping),targets=Object.values(input.childMapping).filter((id):id is string=>id!==null);
   if(keys.length!==intake.children.length||intake.children.some(child=>!Object.hasOwn(input.childMapping,child.clientId))||new Set(targets).size!==targets.length)throw new AppError('INVALID_REQUEST');
   let state=await this.load(tx),family=state.households.find(item=>item.id===scope.householdId&&item.ownerAccountId===scope.accountId);
   if(scope.householdId&&!family)throw new AppError('UNAVAILABLE');
   if(input.expectedRevision!==(family?.revision??0))throw new AppError('CONFLICT');
   if(targets.some(id=>!family?.children.some(child=>child.id===id)))throw new AppError('NOT_FOUND');
   const at=this.clock.now(),wasMember=Boolean(family);
   const apply=(fields:Record<string,unknown>)=>{
    const expectedRevision=state.households.find(item=>item.id===scope.householdId)?.revision??0;
    const next=applyTripCommand(state,scope,{...fields,operationId:randomUUID(),expectedRevision} as TripCommand,{now:at,newId:randomUUID});state=next.state;return next.reply;
   };
   if(!family){
    const created=apply({type:'household.create',profile:intake.profile});
    scope={...scope,householdId:created.householdId!};family=state.households.find(item=>item.id===scope.householdId)!;
   }
   const mapped:Record<string,string>={};
   for(const child of intake.children){
    const target=input.childMapping[child.clientId];
    if(target)mapped[child.clientId]=target;
    else{const{clientId,...value}=child;mapped[clientId]=apply({type:'child.save',child:value}).id!;}
   }
   for(const request of intake.availability){const{childClientId,...value}=request;apply({type:'availability.save',...value,childId:mapped[childClientId]});}
   if(!wasMember)await tx.query("INSERT INTO ls_individual_trips.memberships(workspace_id,account_id,household_id,state,created_at) VALUES($1,$2,$3,'active',$4)",[this.config.workspaceId,scope.accountId,scope.householdId,at]);
   const reply:TripReply={householdId:scope.householdId!,revision:state.households.find(item=>item.id===scope.householdId)!.revision,status:'saved'};
   await this.persist(tx,state,at);
   await tx.query('INSERT INTO ls_individual_trips.operations(workspace_id,operation_id,actor_account_id,request_digest,reply_ciphertext,created_at) VALUES($1,$2,$3,$4,$5,$6)',[this.config.workspaceId,input.operationId,scope.accountId,digest,seal(JSON.stringify(reply),`trip-operation:${this.config.workspaceId}:${input.operationId}`,this.identity.keyring),at]);
   await tx.query('UPDATE ls_individual_trips.pending_intakes SET claimed_at=$3 WHERE workspace_id=$1 AND operation_id=$2',[this.config.workspaceId,input.operationId,at]);
   return{...reply,replayed:false};
  });
  return result;
 }
 async dismissIntake(actor:Actor,operationId:string):Promise<TripReply>{
  if(!individualTripIntakeClaimSchema.shape.operationId.safeParse(operationId).success)throw new AppError('INVALID_REQUEST');
  const digest=createHmac('sha256',this.identity.lookupKey).update(stable({purpose:'fishing-trip-intake-dismiss-v1',actor:actor.id,operationId})).digest('hex');
  return this.database.transaction(async tx=>{
   await lockWorkspace(tx,this.identity.workspaceId);
   const scope=await this.scope(tx,actor,true);if(scope.role!=='parent')throw new AppError('NOT_FOUND');
   const receipt=await one<{actorId:string;digest:string;reply:string}>(tx,'SELECT actor_account_id AS "actorId",request_digest AS digest,reply_ciphertext AS reply FROM ls_individual_trips.operations WHERE workspace_id=$1 AND operation_id=$2',[this.config.workspaceId,operationId]);
   if(receipt){
    if(receipt.actorId!==scope.accountId||receipt.digest!==digest)throw new AppError('CONFLICT');
    return{...JSON.parse(unseal(receipt.reply,`trip-operation:${this.config.workspaceId}:${operationId}`,this.identity.keyring)) as TripReply,replayed:true};
   }
   const row=await one<PendingIntakeRow>(tx,`SELECT operation_id AS "operationId",payload_ciphertext AS payload,claimed_at AS "claimedAt"
    FROM ls_individual_trips.pending_intakes WHERE workspace_id=$1 AND account_id=$2 AND operation_id=$3 AND version=$4 FOR UPDATE`,[this.config.workspaceId,scope.accountId,operationId,INDIVIDUAL_TRIP_INTAKE_VERSION]);
   if(!row)throw new AppError('NOT_FOUND');if(row.claimedAt)throw new AppError('CONFLICT');
   const state=await this.load(tx),family=state.households.find(item=>item.id===scope.householdId&&item.ownerAccountId===scope.accountId);
   if(scope.householdId&&!family)throw new AppError('UNAVAILABLE');
   const reply:TripReply={status:'dismissed',revision:family?.revision??0,...(scope.householdId?{householdId:scope.householdId}:{})};
   await tx.query('INSERT INTO ls_individual_trips.operations(workspace_id,operation_id,actor_account_id,request_digest,reply_ciphertext,created_at) VALUES($1,$2,$3,$4,$5,$6)',[this.config.workspaceId,operationId,scope.accountId,digest,seal(JSON.stringify(reply),`trip-operation:${this.config.workspaceId}:${operationId}`,this.identity.keyring),this.clock.now()]);
   return{...reply,replayed:false};
  });
 }
 private async persist(tx:SqlSession,state:TripState,at:Date):Promise<void>{
  const bytes=Buffer.from(JSON.stringify(state),'utf8'),count=Math.ceil(bytes.length/36000);
  if(count>256)throw new AppError('PAYLOAD_TOO_LARGE');
  await tx.query('DELETE FROM ls_individual_trips.state_chunks WHERE workspace_id=$1',[this.config.workspaceId]);
  for(let index=0;index<count;index++)await tx.query('INSERT INTO ls_individual_trips.state_chunks(workspace_id,revision,chunk_index,payload_ciphertext) VALUES($1,$2,$3,$4)',[this.config.workspaceId,state.revision,index,seal(bytes.subarray(index*36000,(index+1)*36000).toString('base64'),`trip-chunk:${this.config.workspaceId}:${state.revision}:${index}`,this.identity.keyring)]);
  const ciphertext=seal(JSON.stringify({format:'encrypted-chunks-v1',count,sha256:createHash('sha256').update(bytes).digest('hex')}),`individual-trips:${this.config.workspaceId}:${state.revision}`,this.identity.keyring);
  await tx.query('INSERT INTO ls_individual_trips.state(workspace_id,revision,payload_ciphertext,updated_at) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id) DO UPDATE SET revision=EXCLUDED.revision,payload_ciphertext=EXCLUDED.payload_ciphertext,updated_at=EXCLUDED.updated_at',[this.config.workspaceId,state.revision,ciphertext,at]);
 }
 async execute(actor:Actor,input:unknown,enrollmentConsent=false,guard?:TripNativeGuard):Promise<TripReply>{
  return this.run(actor,input,false,enrollmentConsent,undefined,guard);
 }
 async executeGuarded(actor:Actor,input:unknown,guard:TripNativeGuard):Promise<TripReply>{return this.run(actor,input,false,false,undefined,guard);}
 /** Only request-bound delivery or verified provider adapters may call this.
  * The browser command endpoint explicitly rejects every internal command. */
 async executeInternal(actor:Actor,input:unknown):Promise<TripReply>{return this.run(actor,input,true,false);}
 async recordManualDelivery(actor:Actor,input:unknown,reference:string):Promise<TripReply>{
  if(typeof reference!=='string'||reference.trim().length<1||reference.length>500)throw new AppError('INVALID_REQUEST');
  const command=tripCommandSchema.safeParse(input);if(!command.success||command.data.type!=='delivery.record_sent')throw new AppError('INVALID_REQUEST');
  return this.run(actor,command.data,true,false,reference.trim());
 }
 private async run(actor:Actor,input:unknown,internal:boolean,enrollmentConsent:boolean,deliveryReference?:string,guard?:TripNativeGuard):Promise<TripReply>{
  const parsed=tripCommandSchema.safeParse(input);if(!parsed.success)throw new AppError('INVALID_REQUEST');
  const command:TripCommand=parsed.data;
  if(isInternalTripCommand(command)!==internal)throw new AppError('FORBIDDEN');
  if(command.type==='household.create'&&!enrollmentConsent)throw new AppError('FORBIDDEN');
  const digest=createHmac('sha256',this.identity.lookupKey).update(stable({program:TRIP_VERSION,actor:actor.id,command,deliveryReference:deliveryReference??null})).digest('hex');
  const result=await this.database.transaction(async tx=>{
   // One native workspace lock orders household, seat, shared-resource and money
   // commands consistently; no external provider call occurs while it is held.
   await lockWorkspace(tx,this.identity.workspaceId);
   const scope=await this.scope(tx,actor,command.type==='household.create'&&enrollmentConsent);
   if(guard)await guard(tx);
   if(internal&&scope.role!=='owner')throw new AppError('FORBIDDEN');
   const receipt=await one<{actorId:string;digest:string;reply:string}>(tx,'SELECT actor_account_id AS "actorId",request_digest AS digest,reply_ciphertext AS reply FROM ls_individual_trips.operations WHERE workspace_id=$1 AND operation_id=$2',[this.config.workspaceId,command.operationId]);
   if(receipt){
    if(receipt.actorId!==actor.id||receipt.digest!==digest)throw new AppError('CONFLICT');
    return{...JSON.parse(unseal(receipt.reply,`trip-operation:${this.config.workspaceId}:${command.operationId}`,this.identity.keyring)) as TripReply,replayed:true};
   }
   const initial=await this.load(tx);
   if(command.type==='offer.prepare'||command.type==='week.offer.prepare'){
    const family=initial.households.find(row=>row.id===command.householdId);if(!family)throw new AppError('NOT_FOUND');
    if(!await one(tx,`SELECT a.id FROM ls_identity.accounts a JOIN ls_identity.account_subjects s ON s.workspace_id=a.workspace_id AND s.account_id=a.id
     JOIN ls_identity.people p ON p.workspace_id=s.workspace_id AND p.id=s.person_id AND p.kind='adult'
     JOIN ls_individual_trips.memberships m ON m.workspace_id=a.workspace_id AND m.account_id=a.id
     WHERE a.workspace_id=$1 AND a.id=$2 AND a.role='parent' AND a.state='active' AND a.email_verified_at IS NOT NULL AND m.state='active' AND m.household_id=$3`,[this.config.workspaceId,family.ownerAccountId,family.id]))throw new AppError('NOT_FOUND');
   }
   const operationAt=this.clock.now();
   const {state,reply}=applyTripCommand(initial,scope,command,{now:operationAt,newId:randomUUID});
   if(command.type==='household.create'){
    const household=state.households.find(h=>h.id===reply.householdId&&h.ownerAccountId===actor.id);
    if(!household)throw new AppError('UNAVAILABLE');
    await tx.query("INSERT INTO ls_individual_trips.memberships(workspace_id,account_id,household_id,state,created_at) VALUES($1,$2,$3,'active',$4)",[actor.workspaceId,actor.id,household.id,this.clock.now()]);
   }
   await this.persist(tx,state,this.clock.now());
   await tx.query('INSERT INTO ls_individual_trips.operations(workspace_id,operation_id,actor_account_id,request_digest,reply_ciphertext,created_at) VALUES($1,$2,$3,$4,$5,$6)',[this.config.workspaceId,command.operationId,actor.id,digest,seal(JSON.stringify(reply),`trip-operation:${this.config.workspaceId}:${command.operationId}`,this.identity.keyring),operationAt]);
   if(deliveryReference&&command.type==='delivery.record_sent')await tx.query('INSERT INTO ls_individual_trips.delivery_receipts(workspace_id,operation_id,offer_id,actor_account_id,reference_ciphertext,sent_at) VALUES($1,$2,$3,$4,$5,$6)',[this.config.workspaceId,command.operationId,command.offerId,actor.id,seal(deliveryReference,`trip-delivery:${this.config.workspaceId}:${command.operationId}`,this.identity.keyring),command.sentAt]);
   if(this.options.queueMail)await queueTripOperationalMail(tx,{identity:this.identity,tripConfig:this.config,clock:this.clock},state,command,reply,actor.id);
   return{...reply,replayed:false};
  });
  if(!result.replayed)this.options.onCommitted?.(actor,command.operationId);
  return result;
 }
}
