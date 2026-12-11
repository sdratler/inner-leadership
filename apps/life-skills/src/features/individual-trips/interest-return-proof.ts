import { tokenDigest } from '../identity/crypto.ts';
import { one, type SqlSession } from '../identity/store.ts';
import type { Locale } from '../../lib/locale.ts';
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
