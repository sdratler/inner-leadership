import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { IdentityConfig } from '../identity/config.ts';
import { blindEmail, tokenDigest, TOKEN_PATTERN, unseal } from '../identity/crypto.ts';
import { lockWorkspace } from '../identity/data.ts';
import { one, type IdentityStore } from '../identity/store.ts';
import type { AuthEmailMessage, AuthEmailTransport } from '../../providers/email/transport.ts';

export const SUNDAY_INTEREST_MAIL_PURPOSE = 'fishing-keys-interest-return-v1';
type MailState = 'pending'|'sent'|'failed'|'unknown'|'withdrawn'|'suppressed';
type Row = {state:Exclude<MailState,'suppressed'>; locale:'en'|'he'; link:string|null; tokenDigest:string;
  eligible:boolean; contactId:string; email:string; emailBlind:string; evidence:string;};
type Transport = (beforeSend:(message:AuthEmailMessage)=>Promise<void>)=>AuthEmailTransport;
const consentEvidence = z.object({product:z.literal('keys_sunday'),locale:z.enum(['en','he']),
  consent:z.object({reply:z.literal(true),version:z.literal('interest-reply-v1')})});

/** Only the server-owned release resolver supplies the bound store and sender.
 * An operation is addressed directly. There is no queue scan or recipient override. */
export async function deliverSundayInterestMail(config:IdentityConfig, operationId:string, from:string,
  currentStore:()=>IdentityStore|null, transport:Transport):Promise<MailState> {
  if (!z.uuid().safeParse(operationId).success) return 'suppressed';
  const store = currentStore();
  if (!store) return 'pending';
  const workspace = config.workspaceId;
  const scope = `interest-event:${workspace}:${operationId}`;
  const fingerprint = createHmac('sha256',config.lookupKey).update(`keys-interest-mail:${workspace}:${operationId}`).digest('hex');
  const key = 'ls-auth-' + [fingerprint.slice(0,8),fingerprint.slice(8,12),fingerprint.slice(12,16),fingerprint.slice(16,20),fingerprint.slice(20,32)].join('-');
  async function inspect(reserve:boolean, expected?:AuthEmailMessage):Promise<{state:MailState;message?:AuthEmailMessage}> {
    if (!currentStore()) return {state:'pending' as MailState};
    return store!.transaction(async tx => {
      await lockWorkspace(tx,workspace);
      const row = await one<Row>(tx,`SELECT a.state,t.locale,t.token_ciphertext AS link,t.token_digest AS "tokenDigest",
        t.claimed_at IS NULL AND t.expires_at>clock_timestamp() AS eligible, c.id AS "contactId",c.contact_ciphertext AS email,
        c.email_blind AS "emailBlind", e.payload_ciphertext AS evidence FROM ls_individual_trips.interest_access_requests a
        JOIN ls_individual_trips.interest_return_tokens t USING (workspace_id,operation_id)
        JOIN ls_individual_trips.interest_events e USING (workspace_id,operation_id,interest_id)
        JOIN ls_individual_trips.interests i ON i.workspace_id=e.workspace_id AND i.id=e.interest_id
        JOIN ls_individual_trips.interest_contacts c ON c.workspace_id=i.workspace_id AND c.id=i.contact_id
        WHERE a.workspace_id=$1 AND a.operation_id=$2 AND i.product='keys_sunday' FOR UPDATE OF a`,[workspace,operationId]);
      if (!row) return {state:'suppressed' as MailState};
      if (row.state !== 'pending') return {state:row.state};
      if (!row.eligible || !row.link) return {state:'suppressed' as MailState};
      const permission=consentEvidence.parse(JSON.parse(unseal(row.evidence,scope,config.keyring)));
      const to=unseal(row.email,`interest-contact:${workspace}:${row.contactId}`,config.keyring);
      const link=new URL(unseal(row.link,`keys-interest-return:${workspace}:${operationId}`,config.keyring));
      const secret=link.hash.slice('#token='.length);
      if (permission.locale!==row.locale || blindEmail(to,config.lookupKey)!==row.emailBlind ||
          !TOKEN_PATTERN.test(secret) || tokenDigest(secret)!==row.tokenDigest ||
          link.href!==`${config.origin}/${row.locale}/trips/keys/return#token=${secret}`) return {state:'suppressed' as MailState};
      const he = row.locale==='he';
      const message:AuthEmailMessage = {from,to,idempotencyKey:key,
        subject:he?'הבקשה שלכם לדיג ביום ראשון':'Your Sunday fishing inquiry',
        text:he?`הבקשה שלכם נשמרה. לא נשמר מקום ואין חיוב. פתחו את הקישור הפרטי כדי להיכנס ולשייך את הבקשה למשפחה שלכם. תוקף הקישור הוא 24 שעות.\n\n${link.href}`:
          `Your inquiry is saved. No seat is reserved and there is no charge. Open this private link to sign in and attach the inquiry to your family. The link expires in 24 hours.\n\n${link.href}`};
      if (reserve) {
        if (!currentStore() || !expected || expected.to!==message.to || expected.from!==message.from ||
            expected.idempotencyKey!==key || expected.subject!==message.subject || expected.text!==message.text || expected.html!==undefined) {
          return {state:'suppressed' as MailState};
        }
        // Commit uncertainty before the non-idempotent send. A dropped response
        // or process crash leaves an explicit outcome that cannot auto-replay.
        await tx.query("UPDATE ls_individual_trips.interest_access_requests SET state='unknown',updated_at=clock_timestamp() WHERE workspace_id=$1 AND operation_id=$2",[workspace,operationId]);
      }
      return {state:'pending' as MailState,message};
    });
  }
  let attempted=false, held:MailState='pending';
  try {
    const candidate = await inspect(false);
    if (!candidate.message) return candidate.state;
    const provider=transport(async message=>{
      const reservation=await inspect(true,message);
      if(!reservation.message){held=reservation.state;throw Error('INTEREST_MAIL_NOT_ADMITTED');}
      attempted=true;
    });
    const result=await provider.send(candidate.message);
    if(!attempted || !result.providerId) return attempted?'unknown':'pending';
    await store.transaction(tx=>tx.query("UPDATE ls_individual_trips.interest_access_requests SET state='sent',updated_at=clock_timestamp() WHERE workspace_id=$1 AND operation_id=$2 AND state='unknown'",[workspace,operationId]));
    return 'sent';
  } catch {return attempted?'unknown':held;}
}
