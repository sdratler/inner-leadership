-- Additive private pending forms and recovery cooldowns. No runtime DDL or seed.
CREATE TABLE ls_individual_trips.pending_intakes (
 workspace_id uuid NOT NULL,
 operation_id uuid NOT NULL,
 account_id uuid NOT NULL,
 version text NOT NULL CHECK(version='fishing-trip-intake-v1'),
 payload_ciphertext text NOT NULL,
 created_at timestamptz NOT NULL,
 claimed_at timestamptz,
 PRIMARY KEY(workspace_id,operation_id),
 FOREIGN KEY(workspace_id,operation_id) REFERENCES ls_individual_trips.registration_receipts(workspace_id,operation_id),
 FOREIGN KEY(workspace_id,account_id) REFERENCES ls_identity.accounts(workspace_id,id)
);
CREATE INDEX pending_intakes_own_account ON ls_individual_trips.pending_intakes(workspace_id,account_id,created_at) WHERE claimed_at IS NULL;
CREATE TABLE ls_individual_trips.recovery_requests (
 workspace_id uuid NOT NULL,
 operation_id uuid NOT NULL,
 email_blind text NOT NULL,
 created_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,operation_id),
 FOREIGN KEY(workspace_id,operation_id) REFERENCES ls_individual_trips.registration_receipts(workspace_id,operation_id)
);
CREATE INDEX recovery_requests_cooldown ON ls_individual_trips.recovery_requests(workspace_id,email_blind,created_at);
COMMENT ON TABLE ls_individual_trips.pending_intakes IS 'Immutable encrypted public form submissions. Only their exact fresh verified native parent can review and explicitly claim them; no household or case is inferred from an email or name.';
