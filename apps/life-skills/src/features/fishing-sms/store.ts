import 'server-only';
import {createHmac,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {AppError} from '../../lib/errors.ts';
import {seal,unseal} from '../identity/crypto.ts';
import {lockWorkspace} from '../identity/data.ts';
import {one,type SqlSession} from '../identity/store.ts';
import type {Actor} from '../identity/types.ts';
import type {IndividualTripStore} from '../individual-trips/store.ts';
import {fishingSmsBinding,fishingSmsInbound,fishingSmsPhone,fishingSmsProgress,FISHING_SMS_PAGE,FISHING_SMS_VERSION,
  type FishingSmsBinding,type FishingSmsInbound,type FishingSmsLead,type FishingSmsProgress} from './contract.ts';
import {fishingSmsCanReply,isFishingSmsStop,stepFishingSms} from './flow.ts';

type Inquiry = {id:string;binding:string;progress:string;lastEventAt:Date;createdAt:Date;updatedAt:Date};
type Receipt = {digest:string;replyId:string|null;state:string;collecting:boolean};
const selectInquiry = 'SELECT id,binding_ciphertext AS binding,progress_ciphertext AS progress,last_event_at AS "lastEventAt",created_at AS "createdAt",updated_at AS "updatedAt" FROM ls_individual_trips.sms_inquiries';
const empty = {replyId:null,active:false};
// A later personal conversation on a shared phone must not become the next form answer.
const formWindow = 24 * 60 * 60 * 1000;
function collecting(s:FishingSmsProgress):boolean {
  return !s.stopped && !s.resumeRequired && !s.needsOwner && ['adult','name','area','dates'].includes(s.phase);
}

export class FishingSmsStore {
  constructor(readonly trips:IndividualTripStore) {}
  private get workspace() { return this.trips.identity.workspaceId; }
  private digest(domain:string,...values:string[]) {
    return createHmac('sha256',this.trips.identity.lookupKey).update(JSON.stringify([FISHING_SMS_VERSION,this.workspace,domain,...values])).digest('hex');
  }
  private aad(id:string,purpose:string) { return [FISHING_SMS_VERSION,this.workspace,id,purpose].join('/'); }
  private pack(value:unknown,id:string,purpose:string) { return seal(JSON.stringify(value),this.aad(id,purpose),this.trips.identity.keyring); }
  private unpack<T>(value:string,id:string,purpose:string,schema:z.ZodType<T>):T {
    try {return schema.parse(JSON.parse(unseal(value,this.aad(id,purpose),this.trips.identity.keyring)));}
    catch {throw new AppError('UNAVAILABLE');}
  }
  private binding(row:Inquiry) {return this.unpack(row.binding,row.id,'binding',fishingSmsBinding);}
  private progress(row:Inquiry) {return this.unpack(row.progress,row.id,'progress',fishingSmsProgress);}
  private async bridgeTx<T>(task:(tx:SqlSession)=>Promise<T>) {
    return this.trips.database.transaction(async tx=>{
      await lockWorkspace(tx,this.workspace);
      const owner=await one(tx,`SELECT a.id FROM ls_identity.accounts a JOIN ls_identity.account_subjects s
        ON s.workspace_id=a.workspace_id AND s.account_id=a.id JOIN ls_identity.people p ON p.workspace_id=s.workspace_id AND p.id=s.person_id
        WHERE a.workspace_id=$1 AND a.id=$2 AND a.state='active' AND a.role='practitioner'
        AND a.email_verified_at IS NOT NULL AND p.kind='adult'`,[this.workspace,this.trips.config.ownerAccountId]);
      if (!owner) throw new AppError('UNAVAILABLE');
      return task(tx);
    });
  }
  private async ownerTx<T>(actor:Actor, task:(tx:SqlSession)=>Promise<T>) {
    return this.trips.withScopedState(actor,async(tx,scope)=>{
      if (scope.role!=='owner') throw new AppError('NOT_FOUND');
      return task(tx);
    });
  }

  /** The calling service authenticates the local bridge and current direct SMS account/line.
   * This operation never accepts a browser-supplied household, actor or program identifier. */
  async ingest(raw:FishingSmsInbound, options:{manualOnly?:boolean}={}):Promise<{replyId:string|null;active:boolean}> {
    const e=fishingSmsInbound.parse(raw), ts=new Date(e.occurredAt), now=this.trips.clock.now();
    const since=new Date(now.getTime()-formWindow);
    if (ts.getTime()>now.getTime()+300_000) throw new AppError('INVALID_REQUEST');
    if (ts<since && !isFishingSmsStop(e.text)) return empty;
    const account=this.digest('account',e.accountId), phone=this.digest('phone',e.phone);
    const event=this.digest('event',e.accountId,e.chatId,e.eventId);
    const digest=this.digest('request',e.phone,e.text,ts.toISOString());
    return this.bridgeTx(async tx=>{
      const seen=await one<Receipt>(tx,`SELECT r.request_digest AS digest,r.reply_id AS "replyId",r.state,(i.collecting AND i.last_event_at>=$3) AS collecting FROM ls_individual_trips.sms_receipts r
        JOIN ls_individual_trips.sms_inquiries i ON i.workspace_id=r.workspace_id AND i.id=r.inquiry_id
        WHERE r.workspace_id=$1 AND r.event_digest=$2`,[this.workspace,event,since]);
      if (seen) {
        if(seen.digest!==digest)throw new AppError('CONFLICT');
        return {replyId:!options.manualOnly&&seen.state==='pending'?seen.replyId:null,active:!options.manualOnly&&seen.collecting};
      }
      const row=await one<Inquiry>(tx,selectInquiry+' WHERE workspace_id=$1 AND account_digest=$2 AND phone_digest=$3',[this.workspace,account,phone]);
      if(row && this.binding(row).chatId!==e.chatId && !isFishingSmsStop(e.text)) return empty;
      let current=row?this.progress(row):null;
      if(current && row && collecting(current) && row.lastEventAt<since)current={...current,resumeRequired:true};
      const stillActive={replyId:null,active:!options.manualOnly&&!!current&&collecting(current)};
      if(row && ts<row.lastEventAt && !isFishingSmsStop(e.text))return stillActive;
      const step=stepFishingSms(current,e.text,options.manualOnly);
      if (!step) return stillActive;
      const id=row?.id??randomUUID(), progress=this.pack(step.progress,id,'progress');
      if (!row) {
        const binding=this.pack({accountId:e.accountId,chatId:e.chatId,phone:e.phone},id,'binding');
        await tx.query(`INSERT INTO ls_individual_trips.sms_inquiries
          (workspace_id,id,account_digest,phone_digest,binding_ciphertext,progress_ciphertext,collecting,last_event_at,created_at,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,[this.workspace,id,account,phone,binding,progress,collecting(step.progress),ts,now]);
      } else {
        await tx.query(`UPDATE ls_individual_trips.sms_inquiries SET progress_ciphertext=$3, collecting=$4,
          last_event_at=GREATEST(last_event_at,$5), updated_at=$6 WHERE workspace_id=$1 AND id=$2`,[this.workspace,id,progress,collecting(step.progress),ts,now]);
        // Supersede any unreserved prompt; STOP therefore cancels a pending response atomically.
        await tx.query("UPDATE ls_individual_trips.sms_receipts SET state='superseded' WHERE workspace_id=$1 AND inquiry_id=$2 AND state='pending'",[this.workspace,id]);
      }
      const replyId=step.reply?randomUUID():null;
      await tx.query(`INSERT INTO ls_individual_trips.sms_receipts
        (workspace_id,event_digest,request_digest,inquiry_id,reply_id,reply_ciphertext,state,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[this.workspace,event,digest,id,replyId,replyId?this.pack(step.reply,replyId,'reply'):null,replyId?'pending':'none',now]);
      return {replyId,active:!options.manualOnly&&collecting(step.progress)};
    });
  }

  /** Only the winning reservation receives the reply. A lost reply to this call is
   * uncertain and must not cause a second provider send. */
  async reserveReply(rawId:string,accountId:string):Promise<(FishingSmsBinding & {text:string})|null> {
    const id=z.uuid().parse(rawId);
    fishingSmsBinding.shape.accountId.parse(accountId);
    return this.bridgeTx(async tx=>{
      const receipt=await one<{inquiry:string;reply:string}>(tx,`UPDATE ls_individual_trips.sms_receipts r SET state='reserved'
        FROM ls_individual_trips.sms_inquiries i WHERE r.workspace_id=$1 AND r.reply_id=$2 AND r.state='pending'
        AND i.workspace_id=r.workspace_id AND i.id=r.inquiry_id AND i.account_digest=$3 AND r.created_at>=$4
        RETURNING r.inquiry_id AS inquiry,r.reply_ciphertext AS reply`,[this.workspace,id,this.digest('account',accountId),new Date(this.trips.clock.now().getTime()-formWindow)]);
      if(!receipt) return null;
      const row=await one<Inquiry>(tx,selectInquiry+' WHERE workspace_id=$1 AND id=$2',[this.workspace,receipt.inquiry]);
      if(!row||this.progress(row).stopped)throw new AppError('UNAVAILABLE');
      return {...this.binding(row),text:this.unpack(receipt.reply,id,'reply',z.string())};
    });
  }
  async finishReply(rawId:string,outcome:'accepted'|'unknown',accountId:string):Promise<void> {
    const id=z.uuid().parse(rawId);z.enum(['accepted','unknown']).parse(outcome);
    fishingSmsBinding.shape.accountId.parse(accountId);
    return this.bridgeTx(async tx=>{
      const row=await one(tx,`UPDATE ls_individual_trips.sms_receipts r SET state=$3 FROM ls_individual_trips.sms_inquiries i
        WHERE r.workspace_id=$1 AND r.reply_id=$2 AND r.state IN ('reserved',$3)
        AND i.workspace_id=r.workspace_id AND i.id=r.inquiry_id AND i.account_digest=$4
        RETURNING r.reply_id`,[this.workspace,id,outcome,this.digest('account',accountId)]);
      if(!row)throw new AppError('CONFLICT');
    });
  }
  async activeChats(accountId:string,cursor?:string):Promise<{chats:FishingSmsBinding[];nextCursor:string|null}> {
    fishingSmsBinding.shape.accountId.parse(accountId);
    const after=cursor===undefined?null:z.uuid().parse(cursor);
    return this.bridgeTx(async tx=>{
      const rows=await tx.query<Inquiry>(selectInquiry+' WHERE workspace_id=$1 AND account_digest=$2 AND collecting AND last_event_at>=$5 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',
        [this.workspace,this.digest('account',accountId),after,FISHING_SMS_PAGE+1,new Date(this.trips.clock.now().getTime()-formWindow)]);
      const page=rows.slice(0,FISHING_SMS_PAGE);
      return {chats:page.map(row=>this.binding(row)),nextCursor:rows.length>page.length?page.at(-1)!.id:null};
    });
  }
  async list(actor:Actor,cursor?:string):Promise<{leads:FishingSmsLead[];nextCursor:string|null}> {
    const after=cursor===undefined?null:z.uuid().parse(cursor);
    return this.ownerTx(actor,async tx=>{
      const rows=await tx.query<Inquiry>(selectInquiry+` WHERE workspace_id=$1 AND ($2::uuid IS NULL OR
        (created_at,id)<(SELECT created_at,id FROM ls_individual_trips.sms_inquiries WHERE workspace_id=$1 AND id=$2))
        ORDER BY created_at DESC,id DESC LIMIT $3`,[this.workspace,after,FISHING_SMS_PAGE+1]);
      const page=rows.slice(0,FISHING_SMS_PAGE);
      return {leads:page.map(row=>{
        const p=this.progress(row);
        return {id:row.id,phone:this.binding(row).phone,phase:p.phase,adultConfirmed:p.adultConfirmed,name:p.name,
          area:p.area,dates:p.dates,needsOwner:p.needsOwner,stopped:p.stopped,canReply:fishingSmsCanReply(p),
          createdAt:row.createdAt.toISOString(),updatedAt:row.updatedAt.toISOString()};
      }),nextCursor:rows.length>page.length?page.at(-1)!.id:null};
    });
  }
  /** Current inquiry follow-up eligibility only, never a marketing label or an identity match. */
  async canReplyToPhone(actor:Actor,phone:string):Promise<boolean> {
    return (await this.replyablePhones(actor,[phone])).has(phone);
  }
  async replyablePhones(actor:Actor,phones:readonly string[]):Promise<Set<string>> {
    const validated=z.array(fishingSmsPhone).max(FISHING_SMS_PAGE).parse(phones);
    const digests=[...new Set(validated.map(phone=>this.digest('phone',phone)))];
    return this.ownerTx(actor,async tx=>{
      const rows=await tx.query<Inquiry>(selectInquiry+` WHERE workspace_id=$1 AND phone_digest IN
        (SELECT phone_digest FROM ls_individual_trips.sms_inquiries WHERE workspace_id=$1 AND phone_digest IN (SELECT jsonb_array_elements_text($2::jsonb))
         GROUP BY phone_digest HAVING count(*)=1)`,[this.workspace,JSON.stringify(digests)]);
      return new Set(rows.filter(row=>fishingSmsCanReply(this.progress(row))).map(row=>this.binding(row).phone));
    });
  }
}
