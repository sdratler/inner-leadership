# Sunday Keys free inquiries

The Sunday Keys campaign accepts an adult email, permission to reply and an optional pickup preference. Its on-site destinations are `/en/florida/trips/keys` and `/he/florida/trips/keys`. The existing Fishing homepage and primary call to action retain their original destination.

## Build and test

Run these commands from `apps/life-skills` with the project's Node version, installed dependencies and Go 1.22 or later. Railway's application-root Railpack configuration pins Go for Linux builds. The module uses the Go standard library. The build places the native executable in `bin/` for the current operating system.

```sh
npm run test:keys-interest
npm run typecheck
npm run lint
npm run build
```

The Go package validates the original bounded JSON and produces the normalized database command, campaign, general-interest target and public receipt. The Fishing service enforces origin, preauthentication, CSRF, rate limits, workspace ownership, encryption and transaction boundaries. It releases the receipt only after the write commits. A specific departure requires approved inventory in a later release.

## Candidate review and rollout

Migration 0157 expands the existing Fishing schema. Use the existing individual-trips release process to verify its ledger and catalog against the target before enabling collection. Test in two separate browser sessions with synthetic identities. Save an inquiry with mail unavailable, reload the owner queue, repeat the identical operation, then check a verified parent's explicit household selection. Confirm a different parent cannot read it. Validate the public form and the private return in both languages.

The campaign defaults closed. `LS_SUNDAY_KEYS_INQUIRY_ENABLED` requires both existing individual-trips switches and native workspace admission. An authorized owner can separately preview the queue with `LS_FISHING_SUNDAY_KEYS_OWNER_ENABLED`. The consent text and data-retention terms still need owner review before collection.

The email handoff applies only to the newly committed request. `LS_SUNDAY_KEYS_INTEREST_EMAIL_ENABLED` and the purpose-specific `LS_SUNDAY_KEYS_INTEREST_EMAIL_ADMISSION_JSON` use the existing pinned workspace, owner, database, TLS and sender controls. A pending delivery retains the inquiry. An unknown result requires individual reconciliation before another attempt.

The return link lets an existing parent sign in or a first-time parent request native account activation. The activation message requires both the Sunday and registration mail admissions. After signing in, a new parent can create an adult household profile and explicitly select the family for the inquiry. Existing sign-in offers account recovery. An expired inquiry link can be replaced by submitting the Sunday form again. Exercise delivery with the isolated test transport during review.

To withdraw the campaign, close collection and its mail admission. Keep owner access available for previously saved requests and retain the additive tables, historical bookings and receipts. Do not process a backlog when reopening.
