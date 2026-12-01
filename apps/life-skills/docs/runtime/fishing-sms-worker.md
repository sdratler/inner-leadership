# Fishing SMS on Windows

Run the worker from a permanent Fishing checkout on the signed-in Windows account that runs Beeper Desktop. Google Messages requires the paired Android phone, Google Messages as its default SMS app and an active SIM. Confirm the mobile plan allows this use. Beeper recommends its local API for personal use. Google Voice accepts an inbound keyword for owner follow-up only. Google prohibits sending Voice texts by script. [Beeper Desktop API](https://developers.beeper.com/desktop-api/) · [Google Voice policy](https://support.google.com/voice/answer/9230450)

## Bind the receiving line

Use the existing individual-trips release procedure for migration `0156_ls_fishing_sms.sql` before enabling SMS. It checks the deployed 0155 predecessor and preserves the trip, household and payment tables. `LS_FISHING_SMS_OWNER_ENABLED=true` exposes the private inquiry panel to the configured Fishing owner independently of public signup.

1. In Beeper Settings → Integrations, enable the local desktop API and keep Remote Access off. Verify the Academy receiving number in the connected phone or provider. For replies through Google Messages, approve the Fishing worker's local OAuth read/write request or create a named worker token in Beeper. These permissions cover the connected accounts. Google Voice manual intake can use a read-only token. A Claude MCP grant is separate from the worker's access. [Beeper authentication](https://developers.beeper.com/desktop-api/mcp/#manual-setup)
2. From PowerShell at the repository root, save a manually created token via the masked prompt below. Skip `StoreBeeperToken` if the worker's OAuth grant is already saved. `Accounts` shows only supported SMS account metadata. Match its exact account ID, network, connected status and own E.164 number to the independently verified line. An absent or different number prevents configuration.
3. Configure the worker. This sets the earliest eligible message timestamp to the first successful configuration. Repeating configuration for the same line preserves progress. It generates a separate random credential and prints only the SHA-256 digest needed by Railway.

```powershell
$worker = '.\apps\life-skills\scripts\fishing-sms.ps1'
& $worker -Action StoreBeeperToken
& $worker -Action Accounts
& $worker -Action Configure -AccountId '<exact Beeper account ID>' -Line '<verified +countrycode number>' -Mode google-messages
```

For Google Voice use `-Mode google-voice-manual`. Set the Fishing Railway service variables `LS_FISHING_SMS_ENABLED=true`, `LS_FISHING_SMS_ACCOUNT_ID`, `LS_FISHING_SMS_PHONE`, `LS_FISHING_SMS_MODE`, and `LS_FISHING_SMS_BRIDGE_SHA256` from the verified binding. Keep `LS_FISHING_SMS_FORM_PUBLISHED=false` during the pilot. Railway receives the digest. Credentials and the conversation checkpoint stay outside Git under `%LOCALAPPDATA%\FishingAcademy\Beeper`, encrypted with Windows DPAPI for the current user.

## Verify one opted-in phone

1. Run `& $worker -Action Check`. It checks the local account/line and the authenticated Fishing endpoint without searching messages.
2. Have an independent, consenting tester send exactly `FISHING` via carrier SMS to the verified number. Inspect the receiving phone and run `& $worker -Action Once`. For Google Messages, observe the reply on the tester's actual phone. Continue with the prompted answers, polling between steps, then verify the same inquiry in the Fishing owner workspace. For Google Voice, verify the owner's manual inquiry. Record redacted times, transport and outcome in the existing private task.
3. Have the tester text `HELP` and run another pass. Confirm the inquiry appears for personal follow-up, the Google Messages tester receives the acknowledgment, and the automated questions pause. The owner handles the family's conversation directly. Send `STOP` from that phone, run another pass and verify suppression in the owner workspace. A subsequent text must cause no automated reply. To test resubscription, send `START` and then `FISHING`. Confirm the site's email and WhatsApp intake still work independently.
4. After the real line test succeeds, set `LS_FISHING_SMS_VERIFIED_PHONE` and `LS_FISHING_SMS_VERIFIED_ACCOUNT` to the tested values and `LS_FISHING_SMS_FORM_PUBLISHED=true`. Recheck the anonymous English and Hebrew forms and the displayed number.

## Operate the worker

`Once` processes one pass. `Watch` polls once a minute until stopped. Use `InstallAtLogon` only when ready to run at every sign-in on this Windows user. It validates the binding, registers a limited interactive task for the current checkout and takes effect at the next sign-in. Use `RemoveAtLogon` to stop and remove that task. Only one worker process can run at a time. Stop a foreground Watch with Ctrl+C before running a separate check.

The computer must stay awake and connected, the user session signed in, and both Beeper and the receiving phone connected. If the computer was offline, the worker resumes at the last completed checkpoint. Beeper's local history depends on its index and may backfill late. The worker accepts visible indexed events from the checkpoint with a two-minute overlap. Compare a known handset receipt with the owner workspace if a reply is missing. Inspect `worker-health.json` in the private directory for the time, counts or failure code. An accepted Beeper send means the desktop queued it. Confirm delivery using the independent handset. Review unknown outcomes manually before any further contact.

The worker searches the bound account's direct incoming messages for exact enrollment, opt-out and handoff keywords. Conversation reads begin at a locally observed opt-in and require an active CRM inquiry. A family can text `HELP` during or after its inquiry to request personal follow-up. Automated collection stops at that message. The worker ignores HELP from someone who has never texted FISHING to this setup. After replacing this computer, an existing parent can text `FISHING` again to establish the local binding. Previously known opt-outs reach the CRM by exact keyword even on a replacement worker. Private message bodies, bearer tokens and family phone numbers do not appear in worker-health output.

Run the provider-free worker tests at any time with `node --test apps/life-skills/scripts/fishing-sms-worker.test.mjs`.

## Group contacts on the owner's phone

A parent who has started an inquiry can text `HELP` to ask the owner for a personal reply. Look for the request in **Text-message inquiries** and reply privately from the verified receiving line. The automated questions pause until the parent texts `FISHING` again.

After a parent completes the text inquiry, the owner can export selected eligible contacts from the private trip workspace. Importing that CSV in the Google Contacts account synced to the phone applies the private **Fishing Academy – SMS** label. The export identifies a contact preference. Check the current inquiry before following up, since an imported file cannot reflect a later STOP.

For direct labeling, use the owner's chosen Google address book and an existing user contact group named exactly **Fishing Academy – SMS**. Set the Fishing-specific `LS_FISHING_SMS_CONTACTS_ENABLED`, `LS_FISHING_SMS_CONTACTS_GROUP` (the group resource ID), `LS_FISHING_SMS_CONTACTS_OWNER_EMAIL`, `LS_FISHING_SMS_CONTACTS_OWNER_SUBJECT`, `LS_FISHING_SMS_CONTACTS_CLIENT_ID`, `LS_FISHING_SMS_CONTACTS_CLIENT_SECRET` and `LS_FISHING_SMS_CONTACTS_REFRESH_TOKEN` for that grant. Select one saved contact in the owner panel. Direct labeling checks the exact international phone number and reads the label back from Google. A phone must sync that same Google account to display the label. Each parent keeps an individual text conversation.
