import 'server-only';
import {z} from 'zod';
import {AppError} from '../../lib/errors.ts';
import {googleContactsConfig, GoogleContactsClient, GoogleContactsError, hasInternationalContactPhone} from '../contact-ops/server/google-contacts.ts';
import type {Actor} from '../identity/types.ts';
import {FISHING_SMS_LABEL} from './config.ts';
import type {FishingSmsStore} from './store.ts';
import {fishingSmsPhone} from './contract.ts';

export const fishingSmsLabelAction = z.discriminatedUnion('action', [
  z.object({action:z.literal('label'), contactId:z.uuid(), cursor:z.uuid().optional()}).strict(),
  z.object({action:z.literal('export'), contactId:z.uuid().optional(), cursor:z.uuid().optional()}).strict(),
]);

type Environment = Record<string,string|undefined>;
function phoneLabelConnection(env: Environment) {
  const group = env.LS_FISHING_SMS_CONTACTS_GROUP;
  if (env.LS_FISHING_SMS_CONTACTS_ENABLED !== 'true' || !group || !/^contactGroups\/[A-Za-z0-9_-]{1,120}$/.test(group)) return null;
  try {
    const config = googleContactsConfig({
      LS_CONTACTS_GOOGLE_ENABLED:'true',
      LS_AUTH_GOOGLE_CLIENT_ID:env.LS_FISHING_SMS_CONTACTS_CLIENT_ID,
      LS_AUTH_GOOGLE_CLIENT_SECRET:env.LS_FISHING_SMS_CONTACTS_CLIENT_SECRET,
      LS_CONTACTS_GOOGLE_REFRESH_TOKEN:env.LS_FISHING_SMS_CONTACTS_REFRESH_TOKEN,
      LS_CONTACTS_GOOGLE_OWNER_EMAIL:env.LS_FISHING_SMS_CONTACTS_OWNER_EMAIL,
      LS_CONTACTS_GOOGLE_OWNER_SUBJECT:env.LS_FISHING_SMS_CONTACTS_OWNER_SUBJECT,
    });
    return config ? {group, config} : null;
  } catch { return null; }
}

export function fishingSmsContactGroupOwner(env: Environment) { return phoneLabelConnection(env)?.config.ownerEmail ?? null; }

export function fishingSmsContactGroup(env: Environment) {
  const connection = phoneLabelConnection(env);
  if (!connection) return null;
  return {group:connection.group, client: new GoogleContactsClient(connection.config,fetch,Date.now,FISHING_SMS_LABEL,hasInternationalContactPhone)};
}

type PhoneEntry = {name:string|null;phone:string};
function csvName(value: string | null) {
  const name = (value ?? '').replace(/[\p{Cc}\u2028\u2029]/gu,' ').trim();
  const safe = /^[=+\-@]/.test(name.normalize('NFKC').trimStart()) ? "'"+name : name;
  return '"'+safe.replace(/"/g,'""')+'"';
}

export function fishingSmsGoogleCsv(contacts: PhoneEntry[]) {
  const lines = ['First Name,Phone 1 - Label,Phone 1 - Value,Labels'];
  for (const c of contacts) {
    lines.push([csvName(c.name),'Mobile',fishingSmsPhone.parse(c.phone),FISHING_SMS_LABEL].join(','));
  }
  return '\ufeff'+lines.join('\r\n')+'\r\n';
}

type Projection = {group:string; client:Pick<GoogleContactsClient,'findByPhone'|'labelExisting'>};

export async function runFishingSmsLabelAction(
  store: Pick<FishingSmsStore,'list'|'canReplyToPhone'|'replyablePhones'>, actor: Actor,
  request: z.infer<typeof fishingSmsLabelAction>, provider: Projection|null,
) {
  const page = await store.list(actor,request.cursor);
  const eligible = page.leads.filter(c=>c.canReply && (!request.contactId || c.id===request.contactId));
  if (!eligible.length) throw new AppError('CONFLICT');
  if (request.action==='export') {
    const allowed = await store.replyablePhones(actor,eligible.map(c=>c.phone));
    const rows = eligible.filter(c=>allowed.has(c.phone));
    if (!rows.length) throw new AppError('CONFLICT');
    return {kind:'csv',csv:fishingSmsGoogleCsv(rows)} as const;
  }
  if (!provider) throw new AppError('UNAVAILABLE');
  const phone=eligible[0]!.phone;
  const requireCurrent=async()=>{
    if (!await store.canReplyToPhone(actor,phone)) throw new AppError('CONFLICT');
  };
  await requireCurrent();
  try {
    const match=await provider.client.findByPhone(phone);
    if(match.state!=='existing') return {kind:'status',status:match.state} as const;
    const saved=await provider.client.labelExisting(provider.group,match.contacts[0]!.resourceName,phone,requireCurrent);
    return {kind:'status',status:saved.replayed?'already_labeled':'labeled'} as const;
  } catch(error) {
    if (error instanceof GoogleContactsError) throw new AppError('UNAVAILABLE');
    throw error;
  }
}
