import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../lib/errors.ts';
import type { IdentityConfig } from '../identity/config.ts';
import { blindEmail, canonicalEmail, seal, unseal } from '../identity/crypto.ts';
import { freshActor, lockWorkspace } from '../identity/data.ts';
import { one, type IdentityStore } from '../identity/store.ts';
import type { Actor, IdentityClock } from '../identity/types.ts';
import type { TripRuntimeConfig } from './config.ts';
import type { SundayKeysInterestInput } from './interest-input.ts';
import { issueInterestReturn } from './interest-return.ts';

const queuePageSize = 30;
type PickupArea = NonNullable<SundayKeysInterestInput['pickupArea']>;
const savedPreferences = z.strictObject({
  campaign: z.literal('jlfa-keys-sunday-interest'),
  pickupArea: z.enum(['north_miami_beach', 'boca', 'hollywood', 'miami_beach']).nullable(),
});

export class SundayKeysInterestService {
  constructor(private readonly store: IdentityStore, private readonly config: IdentityConfig, private readonly clock: IdentityClock,
    private readonly onCommitted?: (operationId: string) => void) {}

  private digest(purpose: string, values: readonly unknown[]) {
    return createHmac('sha256', this.config.lookupKey)
      .update(JSON.stringify(['fishing-interest-v1', this.config.workspaceId, purpose, ...values])).digest('hex');
  }

  /** The caller has validated the public contract and preauth cookie. Only a
   * committed event may produce a receipt. Transport never runs in this write. */
  async save(input: SundayKeysInterestInput, preauthBinding: string) {
    if (!this.config.enabled) throw new AppError('UNAVAILABLE');
    if (!preauthBinding || preauthBinding.length > 512) throw new AppError('INVALID_REQUEST');
    const workspace = this.config.workspaceId;
    const email = canonicalEmail(input.adultEmail);
    const area = input.pickupArea ?? null;
    const { campaign, target } = input;
    const consent = input.consent.version;
    const requestDigest = this.digest('request', [input.product, campaign, target, input.locale, email, input.consent.reply, consent, area]);
    const emailBlind = blindEmail(email, this.config.lookupKey);
    const inserted = await this.store.transaction(async tx => {
      await lockWorkspace(tx, workspace);
      const replay = await one<{digest: string}>(tx, `SELECT request_digest AS digest
        FROM ls_individual_trips.interest_events WHERE workspace_id=$1 AND operation_id=$2`, [workspace, input.operationId]);
      if (replay) {
        if (replay.digest !== requestDigest) throw new AppError('CONFLICT');
        return false;
      }
      const now = this.clock.now();
      const candidateContactId = randomUUID();
      const contact = await one<{id: string}>(tx, `INSERT INTO ls_individual_trips.interest_contacts
        (workspace_id, id, email_blind, contact_ciphertext, key_version, created_at) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (workspace_id, email_blind) DO UPDATE SET email_blind=EXCLUDED.email_blind RETURNING id`,
      [workspace, candidateContactId, emailBlind, seal(email, `interest-contact:${workspace}:${candidateContactId}`, this.config.keyring),
        this.config.keyring.activeKeyId, now]);
      if (!contact) throw new AppError('UNAVAILABLE');

      // A shared address is a routing destination. It cannot establish household membership.
      // Retain each event and start a fresh inquiry when the old one was claimed.
      const previous = await one<{id: string}>(tx, `SELECT id FROM ls_individual_trips.interests
        WHERE workspace_id=$1 AND contact_id=$2 AND product=$3 AND target_key=$4
        AND claimed_account_id IS NULL FOR UPDATE`, [workspace, contact.id, input.product, target]);
      const interestId = previous?.id ?? randomUUID();
      const prefs = seal(JSON.stringify({ campaign, pickupArea: area }),
        `interest-preferences:${workspace}:${interestId}`, this.config.keyring);
      const areaDigest = area ? this.digest('pickup', [area]) : null;
      await tx.query(`INSERT INTO ls_individual_trips.interests (workspace_id,id,contact_id,product,target_key,
        locale,preferences_ciphertext,pickup_digest,consent_version,consent_at,revision,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$10,$5,$6,$7,$8,$9,1,$9,$9)
        ON CONFLICT (workspace_id,id) DO UPDATE SET locale=EXCLUDED.locale,preferences_ciphertext=EXCLUDED.preferences_ciphertext,
        pickup_digest=EXCLUDED.pickup_digest,consent_version=EXCLUDED.consent_version,consent_at=EXCLUDED.consent_at,
        revision=ls_individual_trips.interests.revision+1,updated_at=EXCLUDED.updated_at`,
      [workspace, interestId, contact.id, input.product, input.locale, prefs, areaDigest, consent, now, target]);
      const evidence = seal(JSON.stringify({ product: input.product, locale: input.locale, campaign, pickupArea: area,
        consent: { reply: true, version: consent } }), `interest-event:${workspace}:${input.operationId}`, this.config.keyring);
      await tx.query(`INSERT INTO ls_individual_trips.interest_events
        (workspace_id,operation_id,interest_id,request_digest,preauth_digest,payload_ciphertext,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [workspace, input.operationId, interestId, requestDigest,
        this.digest('preauth', [preauthBinding]), evidence, now]);
      await tx.query(`INSERT INTO ls_individual_trips.interest_access_requests
        (workspace_id,operation_id,interest_id,state,created_at,updated_at) VALUES ($1,$2,$3,'pending',$4,$4)`,
      [workspace, input.operationId, interestId, now]);
      await issueInterestReturn(tx, this.config, { operationId: input.operationId, locale: input.locale, now });
      return true;
    });
    if (inserted && this.onCommitted) {
      // Losing the request-local scheduling hint leaves the durable task pending.
      try { this.onCommitted(input.operationId); } catch { console.error('FISHING_INTEREST_SCHEDULING_FAILED'); }
    }
    return input.receipt;
  }

  async listOwner(actor: Actor, trip: TripRuntimeConfig, after?: string, area?: PickupArea) {
    const workspace = this.config.workspaceId;
    if (actor.workspaceId !== workspace || trip.workspaceId !== workspace || trip.origin !== this.config.origin ||
        actor.id !== trip.ownerAccountId) throw new AppError('NOT_FOUND');
    if (after && !z.uuid().safeParse(after).success) throw new AppError('INVALID_REQUEST');
    return this.store.transaction(async tx => {
      const account = await freshActor(tx, actor, this.clock.now());
      if (account.role !== 'practitioner' || !account.emailVerifiedAt || !await one(tx,
        "SELECT 1 FROM ls_identity.people WHERE workspace_id=$1 AND id=$2 AND kind='adult'", [workspace, account.personId])) {
        throw new AppError('NOT_FOUND');
      }
      const rows = await tx.query<{
        id: string; contact_id: string; contact_ciphertext: string; preferences_ciphertext: string;
        created_at: Date; requests: number; verified: number; locale: 'en' | 'he';
      }>(`SELECT i.id, c.id AS contact_id, c.contact_ciphertext, i.preferences_ciphertext,
          i.created_at, i.locale, receipts.requests, receipts.verified
        FROM ls_individual_trips.interests i JOIN ls_individual_trips.interest_contacts c
          ON c.workspace_id=i.workspace_id AND c.id=i.contact_id
        CROSS JOIN LATERAL (SELECT count(*)::int AS requests, count(t.claimed_at)::int AS verified
          FROM ls_individual_trips.interest_events e JOIN ls_individual_trips.interest_return_tokens t
            ON t.workspace_id=e.workspace_id AND t.operation_id=e.operation_id
          WHERE e.workspace_id=i.workspace_id AND e.interest_id=i.id) receipts
        WHERE i.workspace_id=$1 AND i.product='keys_sunday' AND ($2::text IS NULL OR i.pickup_digest=$2)
          AND ($3::uuid IS NULL OR (i.created_at,i.id) < (SELECT created_at,id FROM ls_individual_trips.interests
            WHERE workspace_id=$1 AND id=$3 AND product='keys_sunday'))
        ORDER BY i.created_at DESC,i.id DESC LIMIT $4`, [workspace, area ? this.digest('pickup', [area]) : null, after ?? null, queuePageSize + 1]);
      const inquiries = rows.slice(0, queuePageSize).map(row => ({
        id: row.id, receivedAt: new Date(row.created_at).toISOString(), requests: row.requests, verified: row.verified, locale: row.locale,
        email: unseal(row.contact_ciphertext, `interest-contact:${workspace}:${row.contact_id}`, this.config.keyring),
        pickupArea: savedPreferences.parse(JSON.parse(unseal(row.preferences_ciphertext,
          `interest-preferences:${workspace}:${row.id}`, this.config.keyring))).pickupArea,
      }));
      return { inquiries, nextCursor: rows.length > queuePageSize ? inquiries.at(-1)!.id : null };
    });
  }
}
