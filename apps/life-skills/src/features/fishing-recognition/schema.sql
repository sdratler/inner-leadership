-- Additive Fishing-only recognition. No seed, imported learner or runtime DDL.
CREATE TABLE ls_individual_trips.recognition_records (
 workspace_id uuid NOT NULL REFERENCES ls_identity.workspaces(id), id uuid NOT NULL,
 household_id uuid NOT NULL, child_id uuid NOT NULL, revision integer NOT NULL CHECK(revision>0),
 payload_ciphertext text NOT NULL, updated_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,id)
);
CREATE INDEX fishing_recognition_family ON ls_individual_trips.recognition_records(workspace_id,household_id);
CREATE TABLE ls_individual_trips.recognition_events (
 workspace_id uuid NOT NULL, id uuid NOT NULL, record_id uuid NOT NULL, actor_account_id uuid NOT NULL,
 payload_ciphertext text NOT NULL, created_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,record_id) REFERENCES ls_individual_trips.recognition_records(workspace_id,id),
 FOREIGN KEY(workspace_id,actor_account_id) REFERENCES ls_identity.accounts(workspace_id,id)
);
CREATE TABLE ls_individual_trips.recognition_media (
 workspace_id uuid NOT NULL, id uuid NOT NULL, record_id uuid NOT NULL,
 metadata_ciphertext text NOT NULL, created_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,record_id) REFERENCES ls_individual_trips.recognition_records(workspace_id,id)
);
CREATE TABLE ls_individual_trips.recognition_media_chunks (
 workspace_id uuid NOT NULL, media_id uuid NOT NULL, chunk_index integer NOT NULL CHECK(chunk_index>=0),
 payload_ciphertext text NOT NULL,
 PRIMARY KEY(workspace_id,media_id,chunk_index),
 FOREIGN KEY(workspace_id,media_id) REFERENCES ls_individual_trips.recognition_media(workspace_id,id)
);
CREATE TABLE ls_individual_trips.recognition_operations (
 workspace_id uuid NOT NULL, operation_id uuid NOT NULL, actor_account_id uuid NOT NULL,
 request_digest text NOT NULL, result_ciphertext text NOT NULL, created_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,operation_id),
 FOREIGN KEY(workspace_id,actor_account_id) REFERENCES ls_identity.accounts(workspace_id,id)
);
COMMENT ON TABLE ls_individual_trips.recognition_records IS 'Private native Fishing observations and explicitly issued recognition. No scores, ranking, payment, capacity or safety authority. Sharing and media access require current exact-version permissions.';
