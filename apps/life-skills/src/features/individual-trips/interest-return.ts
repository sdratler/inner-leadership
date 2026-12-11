import 'server-only';
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import type { Locale } from '../../lib/locale.ts';
import type { IdentityConfig } from '../identity/config.ts';
import { opaqueToken, seal, tokenDigest, unseal } from '../identity/crypto.ts';
import { freshActor, lockWorkspace } from '../identity/data.ts';
import { one, type SqlSession } from '../identity/store.ts';
import type { Actor } from '../identity/types.ts';
import type { IndividualTripStore } from './store.ts';

export const interestClaimSchema = z.object({
  locale: z.enum(['en', 'he']),
  householdId: z.uuid(),
  householdRevision: z.number().int().nonnegative(),
  interestRevision: z.number().int().nonnegative(),
}).strict();
type Claim = z.infer<typeof interestClaimSchema>;

/** Called only inside the transaction that inserted the matching access request. */
export async function issueInterestReturn(tx: SqlSession, config: IdentityConfig,
  input: { operationId: string; locale: Locale; now: Date }): Promise<void> {
  const token = opaqueToken();
  const link = new URL(`/${input.locale}/trips/keys/return`, config.origin);
  link.hash = new URLSearchParams({token}).toString();
  const encryptedLink = seal(link.href, `keys-interest-return:${config.workspaceId}:${input.operationId}`, config.keyring);
  await tx.query(`INSERT INTO ls_individual_trips.interest_return_tokens
    (workspace_id,operation_id,locale,token_digest,token_ciphertext,created_at,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [config.workspaceId, input.operationId, input.locale,
    tokenDigest(token), encryptedLink, input.now, new Date(input.now.getTime() + 24 * 60 * 60 * 1000)]);
}

const eventPreferences = z.object({pickupArea:z.enum(['north_miami_beach','boca','hollywood','miami_beach']).nullable()});

export const sundayReturnCookie='__Host-ls-keys-interest';
/** Use inside the existing native workspace transaction. Never use an email match alone. */
export async function validSetupProof(tx:SqlSession, workspace:string, token:string, locale:Locale, emailBlind:string) {
  return Boolean(await one(tx,`SELECT 1 FROM ls_individual_trips.interest_return_tokens t
    JOIN ls_individual_trips.interest_access_requests a USING (workspace_id,operation_id)
    JOIN ls_individual_trips.interests i ON i.workspace_id=a.workspace_id AND i.id=a.interest_id
    JOIN ls_individual_trips.interest_contacts c ON c.workspace_id=i.workspace_id AND c.id=i.contact_id
    WHERE t.workspace_id=$1 AND t.token_digest=$2 AND t.locale=$3 AND c.email_blind=$4 AND i.product='keys_sunday'
      AND i.claimed_account_id IS NULL AND a.state<>'withdrawn' AND t.claimed_at IS NULL AND t.expires_at>clock_timestamp()`,
    [workspace,tokenDigest(token),locale,emailBlind]));
}

export async function needsInterestHousehold(trips:IndividualTripStore,actor:Actor,token:string,locale:Locale) {
  return trips.database.transaction(async tx=>{
    if(actor.workspaceId!==trips.config.workspaceId)throw new AppError('NOT_FOUND');
    await lockWorkspace(tx,actor.workspaceId);
    const adult=await freshActor(tx,actor,trips.clock.now());
    if(adult.role!=='parent'||!adult.emailVerifiedAt || !await one(tx,
      "SELECT 1 FROM ls_identity.people WHERE workspace_id=$1 AND id=$2 AND kind='adult'",[actor.workspaceId,adult.personId]))throw new AppError('NOT_FOUND');
    if(await one(tx,'SELECT 1 FROM ls_individual_trips.memberships WHERE workspace_id=$1 AND account_id=$2',[actor.workspaceId,adult.id]))return false;
    if(!await validSetupProof(tx,actor.workspaceId,token,locale,adult.emailBlind))throw new AppError('NOT_FOUND');
    return true;
  });
}

export async function verifyInterestReturn(trips: IndividualTripStore, actor: Actor, token: string | undefined,
  locale: Locale, claim?: Claim) {
  return trips.withScopedState(actor, async (tx, scope, state) => {
    const family = state.households.find(h => h.id === scope.householdId && h.ownerAccountId === actor.id);
    if (scope.role !== 'parent' || !family) throw new AppError('NOT_FOUND');
    const now = trips.clock.now();
    const current = await freshActor(tx, actor, now);
    if (!claim) {
      // A later browser session can recover a committed receipt using current
      // household authority. An incoming link only recovers its own operation.
      const saved = await one<{operationId:string; payload:string}>(tx, `SELECT t.operation_id AS "operationId", e.payload_ciphertext AS payload
        FROM ls_individual_trips.interest_return_tokens t JOIN ls_individual_trips.interest_events e USING (workspace_id,operation_id)
        WHERE t.workspace_id=$1 AND t.claimed_account_id=$2 AND t.claimed_household_id=$3 AND t.locale=$4 AND t.claimed_at IS NOT NULL
          AND ($5::text IS NULL OR t.token_digest=$5) ORDER BY t.claimed_at DESC,t.operation_id DESC LIMIT 1`,
      [actor.workspaceId, current.id, family.id, locale, token ? tokenDigest(token) : null]);
      if (saved) return {claimed:true as const,...eventPreferences.parse(JSON.parse(unseal(saved.payload,
        `interest-event:${actor.workspaceId}:${saved.operationId}`,trips.identity.keyring)))};
    }
    if (!token) throw new AppError('NOT_FOUND');
    const proof = await one<{operationId:string; interestId:string; revision:number; payload:string}>(tx, `SELECT
      t.operation_id AS "operationId", i.id AS "interestId", i.revision, e.payload_ciphertext AS payload
      FROM ls_individual_trips.interest_return_tokens t
      JOIN ls_individual_trips.interest_events e USING (workspace_id,operation_id)
      JOIN ls_individual_trips.interest_access_requests a USING (workspace_id,operation_id)
      JOIN ls_individual_trips.interests i ON i.workspace_id=a.workspace_id AND i.id=a.interest_id
      JOIN ls_individual_trips.interest_contacts c ON c.workspace_id=i.workspace_id AND c.id=i.contact_id
      WHERE t.workspace_id=$1 AND t.token_digest=$2 AND t.locale=$3 AND i.product='keys_sunday'
        AND t.claimed_at IS NULL AND t.expires_at>GREATEST($4::timestamptz,clock_timestamp())
        AND a.state<>'withdrawn' AND c.email_blind=$5
        AND i.claimed_account_id IS NULL AND i.claimed_household_id IS NULL
      FOR UPDATE OF t,i`, [actor.workspaceId, tokenDigest(token), locale, now, current.emailBlind]);
    if (!proof) throw new AppError('NOT_FOUND');
    const preferences = eventPreferences.parse(JSON.parse(unseal(proof.payload,
      `interest-event:${actor.workspaceId}:${proof.operationId}`,trips.identity.keyring)));
    if (!claim) return {...preferences, householdId:family.id, householdName:family.profile.guardianName,
      householdRevision:family.revision, interestRevision:proof.revision};
    if (claim.householdId !== family.id) throw new AppError('NOT_FOUND');
    if (claim.interestRevision !== proof.revision || claim.householdRevision !== family.revision) {
      throw new AppError('CONFLICT');
    }
    // A shared email can aggregate several independent requests. Only the proven
    // operation can be attached if the aggregate contains other families' events.
    await tx.query(`UPDATE ls_individual_trips.interests i SET
      claimed_account_id=CASE WHEN NOT EXISTS (SELECT 1 FROM ls_individual_trips.interest_events e
        WHERE e.workspace_id=i.workspace_id AND e.interest_id=i.id AND e.operation_id<>$3) THEN $4::uuid END,
      claimed_household_id=CASE WHEN NOT EXISTS (SELECT 1 FROM ls_individual_trips.interest_events e
        WHERE e.workspace_id=i.workspace_id AND e.interest_id=i.id AND e.operation_id<>$3) THEN $5::uuid END,
      revision=revision+1, updated_at=$6 WHERE i.workspace_id=$1 AND i.id=$2`,
    [actor.workspaceId, proof.interestId, proof.operationId, current.id, family.id, now]);
    await tx.query(`UPDATE ls_individual_trips.interest_return_tokens SET token_ciphertext=NULL,
      claimed_at=$3,claimed_account_id=$4,claimed_household_id=$5 WHERE workspace_id=$1 AND operation_id=$2`,
    [actor.workspaceId, proof.operationId, now, current.id, family.id]);
    return {claimed:true as const,...preferences};
  });
}
