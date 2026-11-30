# Fishing recognition (AWARDS-01)

Mount `TripRecognitionPanel({locale,mode,childId?,departureId?})` after the existing
verified native portal gate. Omit filters for Leadership; pass the own-child ID
for Kids or an associated departure ID for trip details. The server repeats all
scope checks. `RecognitionHighlights` is separately mountable with an already
authorized card projection. UI props do not confer a role or audience.

The route is `/api/individual-trips/recognition`, under the existing Fishing
feature admission. Its runtime reuses native identity, configuration, SQL pool,
sessions, CSRF, limits and `IndividualTripStore.withScopedState`. It creates no
provider, account, school learner, case, payment, capacity or safety authority.

The owner defines category/criteria and a concrete observation, saves a private
draft, explicitly attests personal observation, then issues to the own family.
Recorded-trip association requires actual native child attendance. A cohort is
parents with their own recorded child attendance on that same trip, not every
registered family. Shared cards omit other-family child/household identifiers.

Sharing requires a separate verified parent's exact-content permission plus an
explicit owner publication. Public website highlights are a distinct optional
audience. There are no public child profiles or inferred media/device consents.
Content/photo correction invalidates grants. Parent withdrawal, native account
or membership revocation, or instructor revocation is checked again by both card
and media requests. Previously downloaded copies cannot be recalled.

Uploads accept only bounded single-frame JPEG/PNG/WebP raster bytes, at most1MB
and16million decoded pixels. The owner attests this is the selected child with
no other children, cleared adults and source rights. A proportional, orientation
corrected, metadata-stripped WebP is encrypted in native chunks; originals are
not retained or placed under public/. Gallery-only November29 bytes are denied.
Multi-child photos, new video uploads, remote URLs, SVG and gallery-alias imports
are intentionally not upload options. Existing genuine trip galleries remain
separate. Private source references and hashes stay in encrypted owner records.

All mutations share the native workspace transaction/lock, per-record revision,
account-bound idempotency receipt and encrypted append-only event history. State
and provider settlement records are not modified. Native listing is bounded to
500 workspace records and fails closed above that resource bound; exact-record
commands remain available. Extend listing/pagination before exceeding that bound.

Install additive0155 through the existing migration/release procedure, never
runtime DDL. The application role needs SELECT/INSERT/UPDATE on
recognition_records and SELECT/INSERT on recognition_events, recognition_media,
recognition_media_chunks and recognition_operations. Existing native auth/state
reads remain required. No new environment variable or external storage is used.

Controlled tests and native-backed browser evidence are synthetic. They do not
publish an actual award, grant photo consent, establish a deployed route or prove
physical-phone behavior. Current Program/Brand/UI/Architecture remain authoritative.
