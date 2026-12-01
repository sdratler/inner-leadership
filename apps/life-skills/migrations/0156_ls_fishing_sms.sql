-- Adult SMS interest is private and accountless. A sender phone grants no family or payment access.
CREATE TABLE ls_individual_trips.sms_inquiries (
  workspace_id uuid NOT NULL REFERENCES ls_identity.workspaces(id),
  id uuid NOT NULL,
  account_digest text NOT NULL CHECK (account_digest ~ '^[a-f0-9]{64}$'),
  phone_digest text NOT NULL CHECK (phone_digest ~ '^[a-f0-9]{64}$'),
  binding_ciphertext text NOT NULL,
  progress_ciphertext text NOT NULL,
  collecting boolean NOT NULL,
  last_event_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, account_digest, phone_digest)
);
CREATE INDEX sms_inquiries_owner_page ON ls_individual_trips.sms_inquiries (workspace_id, created_at DESC, id DESC);
CREATE INDEX sms_inquiries_bridge_page ON ls_individual_trips.sms_inquiries (workspace_id, account_digest, id) WHERE collecting;

CREATE TABLE ls_individual_trips.sms_receipts (
  workspace_id uuid NOT NULL,
  event_digest text NOT NULL CHECK (event_digest ~ '^[a-f0-9]{64}$'),
  request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
  inquiry_id uuid NOT NULL,
  reply_id uuid,
  reply_ciphertext text,
  state text NOT NULL CHECK (state IN ('none', 'pending', 'reserved', 'accepted', 'unknown', 'superseded')),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, event_digest),
  UNIQUE (workspace_id, reply_id),
  FOREIGN KEY (workspace_id, inquiry_id) REFERENCES ls_individual_trips.sms_inquiries(workspace_id, id),
  CHECK ((state = 'none' AND reply_id IS NULL AND reply_ciphertext IS NULL) OR
         (state <> 'none' AND reply_id IS NOT NULL AND reply_ciphertext IS NOT NULL))
);
CREATE UNIQUE INDEX sms_one_pending_reply ON ls_individual_trips.sms_receipts (workspace_id, inquiry_id) WHERE state = 'pending';
