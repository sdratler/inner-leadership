-- Free campaign inquiries are separate from verified families, seats and payments.
CREATE TABLE ls_individual_trips.interest_contacts (
  workspace_id uuid NOT NULL REFERENCES ls_identity.workspaces(id),
  id uuid NOT NULL,
  email_blind text NOT NULL CHECK (email_blind ~ '^[0-9a-f]{64}$'),
  contact_ciphertext text NOT NULL,
  key_version text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, email_blind)
);

CREATE TABLE ls_individual_trips.interests (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  contact_id uuid NOT NULL,
  product text NOT NULL CHECK (product = 'keys_sunday'),
  target_key text NOT NULL CHECK (target_key = 'general'),
  locale text NOT NULL CHECK (locale IN ('en', 'he')),
  preferences_ciphertext text NOT NULL,
  pickup_digest text CHECK (pickup_digest ~ '^[0-9a-f]{64}$'),
  consent_version text NOT NULL CHECK (consent_version = 'interest-reply-v1'),
  consent_at timestamptz NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  claimed_account_id uuid,
  claimed_household_id uuid,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES ls_individual_trips.interest_contacts(workspace_id, id),
  FOREIGN KEY (workspace_id, claimed_account_id) REFERENCES ls_individual_trips.memberships(workspace_id, account_id),
  CHECK ((claimed_account_id IS NULL) = (claimed_household_id IS NULL))
);
CREATE UNIQUE INDEX interest_unclaimed_target ON ls_individual_trips.interests
  (workspace_id, contact_id, product, target_key) WHERE claimed_account_id IS NULL;
CREATE INDEX interest_owner_page ON ls_individual_trips.interests (workspace_id, created_at DESC, id DESC);
CREATE INDEX interest_owner_area_page ON ls_individual_trips.interests (workspace_id, pickup_digest, created_at DESC, id DESC);

CREATE TABLE ls_individual_trips.interest_events (
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  interest_id uuid NOT NULL,
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  preauth_digest text NOT NULL CHECK (preauth_digest ~ '^[0-9a-f]{64}$'),
  payload_ciphertext text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, operation_id),
  UNIQUE (workspace_id, operation_id, interest_id),
  FOREIGN KEY (workspace_id, interest_id) REFERENCES ls_individual_trips.interests(workspace_id, id)
);

CREATE TABLE ls_individual_trips.interest_access_requests (
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  interest_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'sent', 'failed', 'unknown', 'withdrawn')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, operation_id),
  FOREIGN KEY (workspace_id, operation_id, interest_id)
    REFERENCES ls_individual_trips.interest_events(workspace_id, operation_id, interest_id)
);
CREATE INDEX interest_events_by_interest ON ls_individual_trips.interest_events (workspace_id, interest_id);

-- Sunday interest proof is independent of native login, invitation and password-reset tokens.
CREATE TABLE IF NOT EXISTS ls_individual_trips.interest_return_tokens (
 workspace_id uuid NOT NULL, operation_id uuid NOT NULL, locale text NOT NULL CHECK (locale IN ('en','he')),
 token_digest text NOT NULL CHECK (token_digest ~ '^[a-f0-9]{64}$'), token_ciphertext text,
 created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
 claimed_at timestamptz, claimed_account_id uuid, claimed_household_id uuid,
 PRIMARY KEY (workspace_id,operation_id), UNIQUE (workspace_id,token_digest),
 FOREIGN KEY (workspace_id,operation_id) REFERENCES ls_individual_trips.interest_access_requests(workspace_id,operation_id),
 FOREIGN KEY (workspace_id,claimed_account_id) REFERENCES ls_identity.accounts(workspace_id,id),
 CHECK ((claimed_at IS NULL AND claimed_account_id IS NULL AND claimed_household_id IS NULL AND token_ciphertext IS NOT NULL)
   OR (claimed_at IS NOT NULL AND claimed_account_id IS NOT NULL AND claimed_household_id IS NOT NULL AND token_ciphertext IS NULL))
);
