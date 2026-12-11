import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import { asId } from '../../lib/ids.ts';
import { issueAuthToken } from '../identity/auth-mail.ts';
import type { IdentityConfig } from '../identity/config.ts';
import { blindEmail, canonicalEmail, seal } from '../identity/crypto.ts';
import { accountById, lockWorkspace, type AccountRow } from '../identity/data.ts';
import { recordAction } from '../identity/history.ts';
import { one, type IdentityStore, type SqlSession } from '../identity/store.ts';
import type { AccountId, IdentityClock } from '../identity/types.ts';
import { INDIVIDUAL_TRIP_INTAKE_MAX_BYTES, INDIVIDUAL_TRIP_INTAKE_VERSION, individualTripIntakeSchema } from './intake-contract.ts';

export const INDIVIDUAL_TRIP_REGISTRATION_VERSION = 'fishing-adult-registration-v1';
export const individualTripRegistrationSchema = z.object({
  operationId: z.uuid(), email: z.string().trim().toLowerCase().max(254).email(),
  displayName: z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/.test(value)),
  locale: z.enum(['en', 'he']), adultConfirmed: z.literal(true),
  intake: individualTripIntakeSchema.optional(),
}).strict();
export type IndividualTripRegistrationInput = z.infer<typeof individualTripRegistrationSchema>;
export const individualTripResendSchema = z.object({ operationId: z.uuid(), email: z.string().trim().toLowerCase().max(254).email(), locale: z.enum(['en', 'he']) }).strict();
export type IndividualTripResendInput = z.infer<typeof individualTripResendSchema>;

async function tripCreated(tx: SqlSession, config: IdentityConfig, accountId: AccountId): Promise<boolean> {
  return Boolean(await one(tx, `SELECT a.id FROM ls_identity.accounts a WHERE a.workspace_id=$1 AND a.id=$2 AND EXISTS (
    SELECT 1 FROM ls_individual_trips.registration_receipts r
    JOIN ls_identity.auth_mail_outbox m ON m.workspace_id=r.workspace_id AND m.id=r.outbox_id AND m.account_id=r.account_id AND m.kind='invite'
    JOIN ls_identity.auth_tokens t ON t.workspace_id=m.workspace_id AND t.account_id=m.account_id AND t.token_digest=m.token_digest AND t.purpose='invite'
    WHERE r.workspace_id=a.workspace_id AND r.account_id=a.id AND r.version=$3
      AND r.created_at=a.created_at AND m.created_at=a.created_at AND t.created_at=a.created_at
  )`, [config.workspaceId, accountId, INDIVIDUAL_TRIP_REGISTRATION_VERSION]));
}

type QueuedInvitation = { accountId: AccountId | null; outboxId: string | null };
async function queueInvitation(tx: SqlSession, config: IdentityConfig, account: AccountRow, requestId: string, now: Date): Promise<QueuedInvitation> {
  await issueAuthToken(tx, config, account, { requestId, now }, 'invite');
  const queued = await one<{ id: string }>(tx, "SELECT id FROM ls_identity.auth_mail_outbox WHERE workspace_id=$1 AND account_id=$2 AND kind='invite' AND state='queued' AND created_at=$3 FOR UPDATE", [config.workspaceId, account.id, now]);
  if (!queued) throw new AppError('INTERNAL');
  await recordAction(tx, { requestId, now }, config.workspaceId, null, 'invite_queued');
  return { accountId: account.id, outboxId: queued.id };
}

/** Called only under the workspace lock. Submission and explicit resend share
 * cooldown/provenance; a fresh public form cannot itself create active-account
 * access-mail eligibility. Actual reset tokens/transport remain native-owned. */
async function queueRecovery(tx: SqlSession, config: IdentityConfig, account: AccountRow | null,
  emailBlind: string, requestId: string, now: Date, allowSavedIntakeProof: boolean): Promise<QueuedInvitation> {
  const suppressed = { accountId: null, outboxId: null };
  const cooldown = await one(tx, `SELECT operation_id FROM ls_individual_trips.recovery_requests
    WHERE workspace_id=$1 AND email_blind=$2 AND created_at>GREATEST($3::timestamptz,clock_timestamp())-interval '1 minute' LIMIT 1`, [config.workspaceId, emailBlind, now]);
  if (cooldown || !account || account.role !== 'parent' || !['active', 'invited'].includes(account.state)) return suppressed;
  const adult = await one(tx, "SELECT id FROM ls_identity.people WHERE workspace_id=$1 AND id=$2 AND kind='adult'", [config.workspaceId, account.personId]);
  const member = await one<{ state: string }>(tx, 'SELECT state FROM ls_individual_trips.memberships WHERE workspace_id=$1 AND account_id=$2', [config.workspaceId, account.id]);
  if (!adult || member?.state === 'revoked') return suppressed;
  const owned = await tripCreated(tx, config, account.id);
  if (account.state === 'invited' && owned) {
    const current = await one(tx, `SELECT t.token_digest FROM ls_identity.auth_tokens t
      WHERE t.workspace_id=$1 AND t.account_id=$2 AND t.purpose='invite' AND t.used_at IS NULL AND t.revoked_at IS NULL
      AND t.created_at<=GREATEST($4::timestamptz,clock_timestamp())-interval '1 minute'
      AND EXISTS (SELECT 1 FROM ls_individual_trips.registration_receipts r JOIN ls_identity.auth_mail_outbox m
        ON m.workspace_id=r.workspace_id AND m.id=r.outbox_id AND m.account_id=r.account_id AND m.kind='invite'
        WHERE r.workspace_id=t.workspace_id AND r.account_id=t.account_id AND r.version=$3 AND m.token_digest=t.token_digest)
      AND NOT EXISTS (SELECT 1 FROM ls_identity.auth_tokens later WHERE later.workspace_id=t.workspace_id AND later.account_id=t.account_id
        AND later.purpose='invite' AND later.token_digest<>t.token_digest AND
          (later.created_at>=t.created_at OR later.used_at>t.created_at OR later.revoked_at>t.created_at))`,
    [config.workspaceId, account.id, INDIVIDUAL_TRIP_REGISTRATION_VERSION, now]);
    if (current) return queueInvitation(tx, config, account, requestId, now);
  } else if (account.state === 'active' && account.emailVerifiedAt) {
    const eligible = owned || member?.state === 'active' || allowSavedIntakeProof && await one(tx,
      'SELECT account_id FROM ls_individual_trips.pending_intakes WHERE workspace_id=$1 AND account_id=$2 AND version=$3', [config.workspaceId, account.id, INDIVIDUAL_TRIP_INTAKE_VERSION]);
    if (eligible) await tx.query('INSERT INTO ls_identity.reset_requests(id,workspace_id,email_blind,request_id,created_at) VALUES($1,$2,$3,$4,$5)', [randomUUID(), config.workspaceId, account.emailBlind, requestId, now]);
  }
  return suppressed;
}

/** Identity activation/access intent only. This service grants no Fishing membership, household,
 * case, family or audience. HTTP supplies existing preauth CSRF and rate limits.
 * After invitation activation the adult must use ordinary fresh login and the
 * separate, authenticated explicit Fishing enrollment operation. */
export class IndividualTripRegistrationService {
  constructor(private readonly store: IdentityStore, private readonly config: IdentityConfig,
    private readonly clock: IdentityClock) {}

  async register(raw: IndividualTripRegistrationInput, requestId: string,
    guard?: (tx:SqlSession)=>Promise<boolean>): Promise<{ accepted: true }> {
    const parsed = individualTripRegistrationSchema.safeParse(raw);
    if (!parsed.success || !z.uuid().safeParse(requestId).success) throw new AppError('INVALID_REQUEST');
    if (Buffer.byteLength(JSON.stringify(raw)) > INDIVIDUAL_TRIP_INTAKE_MAX_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');
    if (!this.config.enabled) throw new AppError('UNAVAILABLE');
    const input = parsed.data, email = canonicalEmail(input.email), now = this.clock.now();
    const digest = createHmac('sha256', this.config.lookupKey).update(JSON.stringify([
      INDIVIDUAL_TRIP_REGISTRATION_VERSION, this.config.workspaceId, email,
      input.displayName, input.locale, input.adultConfirmed,
      ...(input.intake ? [INDIVIDUAL_TRIP_INTAKE_VERSION, input.intake] : []),
    ])).digest('hex');
    await this.store.transaction(async tx => {
      await lockWorkspace(tx, this.config.workspaceId);
      if (guard && !await guard(tx)) return;
      const replay = await one<{ digest: string }>(tx, `SELECT request_digest AS digest
        FROM ls_individual_trips.registration_receipts WHERE workspace_id=$1 AND operation_id=$2 FOR UPDATE`,
      [this.config.workspaceId, input.operationId]);
      if (replay) {
        if (replay.digest !== digest) throw new AppError('CONFLICT');
        return;
      }
      // Check the account table itself, including any incomplete subject mapping.
      // Existing identities are unchanged except for explicitly requested
      // recovery of an expired invitation created by this exact signup flow.
      const existing = await one<{ id: AccountId }>(tx, 'SELECT id FROM ls_identity.accounts WHERE workspace_id=$1 AND email_blind=$2',
        [this.config.workspaceId, blindEmail(email, this.config.lookupKey)]);
      let accountId: string | null = null, outboxId: string | null = null;
      let invitedAccount: AccountRow | null = null;
      if (!existing) {
        const id = asId(randomUUID(), 'account'), personId = asId(randomUUID(), 'person');
        accountId = id;
        await tx.query(`INSERT INTO ls_identity.people(id,workspace_id,kind,profile_ciphertext,created_at)
          VALUES($1,$2,'adult',$3,$4)`, [personId, this.config.workspaceId,
          seal(JSON.stringify({ displayName: input.displayName }), `person:${this.config.workspaceId}:${personId}`, this.config.keyring), now]);
        await tx.query(`INSERT INTO ls_identity.accounts
          (id,workspace_id,role,state,locale,email_blind,email_ciphertext,created_at,updated_at)
          VALUES($1,$2,'parent','invited',$3,$4,$5,$6,$6)`, [id, this.config.workspaceId, input.locale,
          blindEmail(email, this.config.lookupKey), seal(email, `email:${this.config.workspaceId}:${id}`, this.config.keyring), now]);
        await tx.query('INSERT INTO ls_identity.account_subjects(workspace_id,account_id,person_id) VALUES($1,$2,$3)',
          [this.config.workspaceId, id, personId]);
        invitedAccount = await accountById(tx, this.config.workspaceId, id);
        if (!invitedAccount) throw new AppError('INTERNAL');
      } else if (!input.intake) {
        // Original creation proof is distinct from current expiry eligibility:
        // older program tokens may have been revoked by an earlier safe renewal.
        // A used/revoked token at or after the eligible token is an authority
        // boundary; this route must never undo owner revocation or token use.
        const renewable = await one<{ id: AccountId }>(tx, `SELECT a.id
          FROM ls_identity.accounts a
          JOIN ls_identity.account_subjects s ON s.workspace_id=a.workspace_id AND s.account_id=a.id
          JOIN ls_identity.people p ON p.workspace_id=s.workspace_id AND p.id=s.person_id AND p.kind='adult'
          WHERE a.workspace_id=$1 AND a.id=$2 AND a.role='parent' AND a.state='invited'
          AND EXISTS (
            SELECT 1 FROM ls_individual_trips.registration_receipts r
            JOIN ls_identity.auth_mail_outbox m ON m.workspace_id=r.workspace_id AND m.id=r.outbox_id
              AND m.account_id=r.account_id AND m.kind='invite'
            JOIN ls_identity.auth_tokens t ON t.workspace_id=m.workspace_id AND t.account_id=m.account_id
              AND t.token_digest=m.token_digest AND t.purpose='invite'
            WHERE r.workspace_id=a.workspace_id AND r.account_id=a.id AND r.version=$3
              AND r.created_at=a.created_at AND m.created_at=a.created_at AND t.created_at=a.created_at
          )
          AND EXISTS (
            SELECT 1 FROM ls_individual_trips.registration_receipts r
            JOIN ls_identity.auth_mail_outbox m ON m.workspace_id=r.workspace_id AND m.id=r.outbox_id
              AND m.account_id=r.account_id AND m.kind='invite'
            JOIN ls_identity.auth_tokens t ON t.workspace_id=m.workspace_id AND t.account_id=m.account_id
              AND t.token_digest=m.token_digest AND t.purpose='invite'
            WHERE r.workspace_id=a.workspace_id AND r.account_id=a.id AND r.version=$3
              AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at<=GREATEST($4::timestamptz,clock_timestamp())
              AND NOT EXISTS (
                SELECT 1 FROM ls_identity.auth_tokens blocked
                WHERE blocked.workspace_id=a.workspace_id AND blocked.account_id=a.id AND blocked.purpose='invite'
                  AND (blocked.used_at IS NOT NULL OR blocked.revoked_at IS NOT NULL) AND blocked.created_at>=t.created_at
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM ls_identity.auth_tokens live
            WHERE live.workspace_id=a.workspace_id AND live.account_id=a.id AND live.purpose='invite'
              AND live.used_at IS NULL AND live.revoked_at IS NULL AND live.expires_at>GREATEST($4::timestamptz,clock_timestamp())
          )`, [this.config.workspaceId, existing.id, INDIVIDUAL_TRIP_REGISTRATION_VERSION, now]);
        if (renewable) {
          invitedAccount = await accountById(tx, this.config.workspaceId, renewable.id);
          if (!invitedAccount) throw new AppError('INTERNAL');
          accountId = invitedAccount.id;
        }
      }
      if (existing && input.intake) {
        const recovered = await queueRecovery(tx, this.config, await accountById(tx, this.config.workspaceId, existing.id), blindEmail(email, this.config.lookupKey), requestId, now, false);
        accountId = recovered.accountId; outboxId = recovered.outboxId;
      } else if (invitedAccount) {
        const queued = await queueInvitation(tx, this.config, invitedAccount, requestId, now);
        accountId = queued.accountId; outboxId = queued.outboxId;
      }
      await tx.query(`INSERT INTO ls_individual_trips.registration_receipts
        (workspace_id,operation_id,request_id,request_digest,version,account_id,outbox_id,delivery_state,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`, [this.config.workspaceId, input.operationId, requestId,
        digest, INDIVIDUAL_TRIP_REGISTRATION_VERSION, accountId, outboxId, outboxId ? 'queued' : 'suppressed', now]);
      if (input.intake) {
        const target = invitedAccount ?? (existing ? await accountById(tx, this.config.workspaceId, existing.id) : null);
        const adult = target && target.role === 'parent' && ['active', 'invited'].includes(target.state) && await one(tx,
          "SELECT id FROM ls_identity.people WHERE workspace_id=$1 AND id=$2 AND kind='adult'", [this.config.workspaceId, target.personId]);
        const revoked = target && await one(tx, "SELECT account_id FROM ls_individual_trips.memberships WHERE workspace_id=$1 AND account_id=$2 AND state='revoked'", [this.config.workspaceId, target.id]);
        if (adult && !revoked) await tx.query(`INSERT INTO ls_individual_trips.pending_intakes
          (workspace_id,operation_id,account_id,version,payload_ciphertext,created_at) VALUES($1,$2,$3,$4,$5,$6)`,
        [this.config.workspaceId, input.operationId, target!.id, INDIVIDUAL_TRIP_INTAKE_VERSION,
          seal(JSON.stringify(input.intake), `trip-intake:${this.config.workspaceId}:${target!.id}:${input.operationId}:${INDIVIDUAL_TRIP_INTAKE_VERSION}`, this.config.keyring), now]);
        await tx.query('INSERT INTO ls_individual_trips.recovery_requests(workspace_id,operation_id,email_blind,created_at) VALUES($1,$2,$3,$4)', [this.config.workspaceId, input.operationId, blindEmail(email, this.config.lookupKey), now]);
      }
    });
    // Identical new/existing/replay response. No public principal or mail handle.
    return { accepted: true };
  }

  /** Explicit request-bound recovery. Legacy registration never queues active resets. */
  async resend(raw: IndividualTripResendInput, requestId: string): Promise<{ accepted: true }> {
    const parsed = individualTripResendSchema.safeParse(raw);
    if (!parsed.success || !z.uuid().safeParse(requestId).success) throw new AppError('INVALID_REQUEST');
    if (!this.config.enabled) throw new AppError('UNAVAILABLE');
    const input = parsed.data, emailBlind = blindEmail(canonicalEmail(input.email), this.config.lookupKey), now = this.clock.now();
    const digest = createHmac('sha256', this.config.lookupKey).update(JSON.stringify(['fishing-adult-recovery-v1', this.config.workspaceId, emailBlind, input.locale])).digest('hex');
    await this.store.transaction(async tx => {
      await lockWorkspace(tx, this.config.workspaceId);
      const replay = await one<{ digest: string }>(tx, 'SELECT request_digest AS digest FROM ls_individual_trips.registration_receipts WHERE workspace_id=$1 AND operation_id=$2 FOR UPDATE', [this.config.workspaceId, input.operationId]);
      if (replay) { if (replay.digest !== digest) throw new AppError('CONFLICT'); return; }
      const existing = await one<{ id: AccountId }>(tx, 'SELECT id FROM ls_identity.accounts WHERE workspace_id=$1 AND email_blind=$2', [this.config.workspaceId, emailBlind]);
      const account = existing ? await accountById(tx, this.config.workspaceId, existing.id) : null;
      const { accountId, outboxId } = await queueRecovery(tx, this.config, account, emailBlind, requestId, now, true);
      await tx.query(`INSERT INTO ls_individual_trips.registration_receipts
        (workspace_id,operation_id,request_id,request_digest,version,account_id,outbox_id,delivery_state,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`, [this.config.workspaceId, input.operationId, requestId, digest, INDIVIDUAL_TRIP_REGISTRATION_VERSION, accountId, outboxId, outboxId ? 'queued' : 'suppressed', now]);
      await tx.query('INSERT INTO ls_individual_trips.recovery_requests(workspace_id,operation_id,email_blind,created_at) VALUES($1,$2,$3,$4)', [this.config.workspaceId, input.operationId, emailBlind, now]);
    });
    return { accepted: true };
  }
}
