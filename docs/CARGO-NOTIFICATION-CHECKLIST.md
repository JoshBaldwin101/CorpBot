# Cargo notification and public forum checklist

Persistent source of truth for Cargo Runs notification and public submission-forum work. A fresh agent must be able to continue from this file without the planning conversation or any external plan file.

Status values: pending, in progress, done, unverified, blocked.

This file does not replace `docs/CARGO-REMEDIATION-CHECKLIST.md`. That file remains the historical Revision 3 remediation record. `SPEC.md` is the controlling product contract. `CORPBOT_NOTIFICATIONS_SPEC.md` remains the guild notification delivery contract.

## Instructions for future agents

Read this checklist before starting any cargo notification, announcement, forum, reviewer-alert, attendance-warning, or photograph-publication batch.

1. Read `SPEC.md`, especially Cargo runs and section 7.2.
2. Read this file in full.
3. Read `docs/CARGO-REMEDIATION-CHECKLIST.md` for historical remediation status. Do not rewrite its completed rows.
4. Read `CORPBOT_NOTIFICATIONS_SPEC.md` and `AGENTS.md`.
5. Implement only the next pending batch unless the user explicitly expands scope. The cargo affiliation and treasury-contribution workstream sits between Batches 3 and 4 and needs its own planning pass before implementation.
6. Distinguish existing behavior from planned behavior. Do not ship UI, disclosures, or privacy claims for a later batch.
7. After the batch, update this file: batch status, defects closed or remaining, validation commands and results, and any new ambiguity.
8. Do not mark live Discord QA verified from mocks, unit tests, or a local fake adapter.
9. Do not change the public privacy page until Josh approves F18 wording and Batch 7 has enabled photograph publication.
10. Do not send live Discord messages, commit, push, or deploy unless the user explicitly asks.

## Current status

| Item | Status | Notes |
| --- | --- | --- |
| Batch 1 policy and documentation | done | Policy recorded. No runtime change. Public privacy page unchanged. |
| Batch 2 delivery reliability | done | Runtime recovery, idempotency, overdue atomicity, and admin retry are in place. Live Discord remains unverified. |
| Batch 3 announcement lifecycle | done | One announcement embed is edited through the voyage lifecycle. Pause and resume no longer post channel replies. Live Discord remains unverified. The embed presentation was refined after the first Batch 3 pass. |
| Cargo affiliation and treasury contributions | pending | Separate workstream scheduled between Batches 3 and 4. Planning pass required before implementation. |
| Batch 4 forum threads, embeds and receipts | pending | |
| Batch 5 reviewer Dashboard notifications | pending | |
| Batch 6 player notifications and attendance warnings | pending | |
| Batch 7 public photographs, disclosure and retention | pending | Blocked on F18 approval before privacy-page publication claims ship. |
| Batch 8 live Discord QA | unverified | Unauthorized until explicitly approved. |
| F18 privacy wording | pending | Josh still needs to approve. Existing F18 text and later photograph-publication draft both wait. |
| Live Discord QA | unverified | Unauthorized. Mocks are not proof. |

Batch 1 changed documentation only. Batches 2 and 3 changed runtime delivery behavior. Nothing in these batches was committed, pushed, merged, deployed, or registered.

## Product intent

The existing SMH cargo submission forum is a public voyage log and social space. CorpBot should preserve that experience while automating submission formatting, publication, payment distribution, and status updates.

The reviewer is the only human required for review decisions. Eliminate unnecessary administrative work.

Preserve existing payment integrity, gameplay rules, and authorization. Retrying a notification must never repeat payment. CorpBot remains the only economy. Approve & pay credits the player's existing wallet exactly once.

## Existing behavior

This is what the code does now. Later batches replace only the parts named in planned behavior.

### Delivery paths

- Player Dashboard notifications and Discord DMs use `notifications` and `notification_deliveries`. Cargo kinds are `cargo_update` and `cargo_request`. The website row is the source of truth. Closed DMs fail permanently and leave the website row.
- Announcement and forum posts use `cargo_outbox`. Sweep is every 30 seconds, 8 attempts, backoff up to 15 minutes. Access off holds outbox jobs. Cargo DMs are held while `cargo:access` is off.
- Cargo Discord sends currently disable mentions.
- After Batch 2, cargo mutations wake the DM and outbox workers. The 15-second and 30-second timers remain as backup.

### Announcements

- Start creates one announcement embed when `announcementChannelId` is set. Author is the player's cached Discord avatar and server display name. Title is `Departure → Destination` using full port names. Description is `Vessel · Propulsion`, then the current status. Footer is `Voyage #N`.
- After Batch 3, that same message is edited through pause, resume, finish, submission, loss report, cancel request, immediate cancel, payment, denial, loss recorded, cancellation close, and reversal.
- Pause and resume edit the original announcement and do not post a channel reply.
- Status wording is `Underway`, `Paused`, `Finished`, `Awaiting review`, `Loss reported`, `Cancellation requested`, `Paid`, `Payment denied`, `Loss recorded`, `Cancelled`, or `Payment reversed`.
- Embed color uses CorpBot signature accents: green `#a8f07a` for Underway and Paid; grey `#a6acaf` for Paused, Finished, Awaiting review, and Cancellation requested; red-orange `#ff8665` for Loss reported, Payment denied, Loss recorded, Cancelled, and Payment reversed.
- The button is Manage run while the voyage is active, paused, or finished, and View run after submission or close. Recovery matches the `cg:open:{runId}` button id, not the visible label.
- Public announcement copy omits payment amounts, denial or reversal reasons, reviewer information, private evidence, Dashboard URLs, event keys, and voyage ids.
- Avatar uses cached guild avatar, then global avatar, then Discord's default avatar.
- Immediate never-left cancel closes the announcement to Cancelled and still creates no forum thread.
- Delivery renders the live voyage at send time. A delayed or retried job cannot restore an older status.
- Previously published plain-text announcements stay associated by stored id and are edited into the embed on the next lifecycle update.
- Missing announcements recover by the voyage button id or by posting one replacement with the current embed.
- Historical voyages keep their stored `announcement_message_id`.
- Announcement channels require Embed Links in addition to View Channel, Send Messages, and Read Message History.
- The description can later add an affiliated company name beneath the vessel line. That affiliation work is not implemented yet.

### Forum

- A thread is created on the first successful forum send, normally after delivery submit, loss report, or after-departure cancel request. Start, pause, resume, and finish do not create a thread.
- Later paid, denied, loss-recorded, and cancelled outcomes reply in the stored `forum_thread_id` when it exists.
- Reverse, evidence request or reply, pause, attendance, and missing photos do not post to the forum.
- The thread title is the first 100 characters of the starter body, including a Dashboard URL that is usually truncated.
- Loss and cancel-request posts currently say `submitted`.
- Titles, starter text, and tags are never edited.
- If no thread exists, a later outcome can create a thread titled only with the outcome and no Dashboard link.
- After Batch 2, cargo uses Discord's real `REQUIRE_TAG` flag. Optional unused tags do not block create.
- After Batch 2, cargo checks live View Channel, Send Messages, Read Message History, and Send Messages in Threads. Attach Files is still not required until Batch 7.
- After Batch 2, archived unlocked threads are unarchived before reply. Locked archived threads fail and retry.
- After Batch 2, forum posts include the stable marker `CorpBot cargo · {runId}`. Recovery searches that marker, then the run id, before creating a second thread.
- After Batch 2, a deleted stored thread is recovered by that marker or recreated once if no matching bot thread remains.
- Historical voyages keep their stored `forum_thread_id`.
- Public posts currently omit photos, player avatar, and embeds.
- Dashboard voyage pages do not offer Open Discord thread.

### Player notices

- Owner Dashboard + DM: overdue once, evidence requested, clarify, withdraw, paid, reversed, denied, loss recorded, closed.
- Evidence-request notices omit the question text. The player sees the question on the voyage.
- Payment notices omit the amount.
- No player DM or Dashboard notice for start, pause, resume, finish, submit, loss report, cancel request, attendance gaps, or automatic missing-evidence findings.
- After Batch 2, overdue copy says "30 days or more".
- After Batch 2, `sweepOverdue` sets the flag and creates the notice in one transaction. If create fails, the flag stays unset and the next sweep retries. The sweep runs at startup, every 30 seconds, and on the daily timer.

### Reviewer notices

- Reviewers receive no Dashboard notification, DM, or role mention.
- The reviewer Cargo queue is the only in-app signal.
- `reviewerRoleId` is authorization only.

### Privacy and retention

- Player voyage views hide queue, witness IDs, notes, and reviewer attendance detail.
- Public start announcements include the player display name.
- Current forum posts omit player name, photos, attendance, and denial reasons.
- Local photos are deleted 90 days after close, 120 days after start if never submitted, or 90 days after cargo access is switched off while a voyage is unfinished. A submitted open voyage keeps photos until close.
- Local deletion does not remove Discord copies, because current forum posts do not attach photographs.
- Image-scan consent is global per user in `cargo_consents` and covers OpenAI reading only.
- The public privacy page does not describe public photograph publication. F18 wording still needs Josh's approval.

### Reviewer identity

- `apps/pi/migrations/0025_guild_member_directory.sql` stores username, names, avatars, bot, and pending. It does not retain roles.
- Live cargo authorization uses `apps/pi/src/bot/cargo-permissions.ts`: owner, Administrator, or configured reviewer role.
- `notifications` requires a `universe_members` row.
- `ensurePersonUnlocked` inserts `discord_users`, `universe_members`, and a zero-balance wallet.

## Approved planned behavior

Implement this in Batches 2 through 8. Do not describe later-batch behavior in UI or privacy text before that batch ships.

### Announcement channel

- Maintain one announcement conversation per voyage.
- Keep the original announcement current through start, pause, resume, finish, submission, loss, cancellation, payment, denial, and reversal.
- Immediate cancellations must close the announcement.
- Avoid unnecessary channel messages. Planned pause and resume edit the original message and do not add channel replies.

### Public submission forum

- Automatically create one thread per reviewable voyage upon delivery submission, loss report, or cancellation request.
- Reuse that thread throughout the remaining voyage lifecycle.
- Use a concise title containing voyage number, vessel and route: `#N · Vessel · From → To`. Discord titles are 1 to 100 characters.
- Use a polished Discord embed with the player's avatar and display name.
- Include vessel, propulsion, company where applicable, cargo type and quantity, distance, maximum speed and current outcome.
- Include company on the voyage snapshot at start. The current snapshot stores name, propulsion, registration, and navigation aids, not company.
- Do not put a View voyage button on public forum posts. Ordinary community members cannot access the private Dashboard voyage.
- Retain private Dashboard links in authorized notifications.
- Preserve a Dashboard Open Discord thread action when `forum_thread_id` is stored.
- Preserve the ability for community members to discuss the voyage. Do not lock or archive the thread on payment.
- Update the original post as the voyage progresses.
- Post concise automatic payment receipts and subsequent outcome updates in the same thread.
- Keep reviewer-role pings out of the public submission forum.
- Reconcile threads with a stable internal voyage identifier in the embed footer, for example `CorpBot cargo · v…`. Do not use a public Dashboard URL as the reconciliation key.
- Store `forum_thread_id` and `forum_starter_message_id`.

### Photograph publication

Photograph publication is Batch 7. Until then, forum posts have no photographs and no public-photo disclosure.

- After Batch 7, automatically attach applicable ordinary voyage photographs in chronological order, including calculator and cargo-amount evidence, only when the player has a current publication acknowledgement.
- Public photograph acknowledgement is persistent per player, per guild, and versioned against material publication-policy changes.
- Keep it separate from image-scan consent.
- Do not require repeated acknowledgement for every voyage.
- Delivery submission may ask for acknowledgement if the current guild policy version is missing.
- Loss reporting and cancellation must remain possible without photograph publication consent.
- If acknowledgement is absent, still create the public thread and embed, and do not publish photographs.
- Never publish historical photographs retroactively without applicable acknowledgement. A later acknowledgement applies to future publications only.
- Distinguish ordinary submission photographs from private reviewer attachments and subsequently requested evidence.
- Publish only owner ordinary evidence with `reviewer_only = 0`, `removed = 0`, and no `evidence_request_id`.
- Never publish reviewer finding files or photographs attached to an evidence request.
- Provide appropriate disclosure before player photographs are publicly published. Do not ship that disclosure before Batch 7.

### Privacy and compliance

- Omit compliance checklists, attendance breakdowns, witness identities, declarations, suspected violations, reviewer notes, evidence requests and detailed denial reasons from public posts.
- Preserve the existing declare-exceptions philosophy.
- Never fabricate compliance for an unverifiable condition.
- Public outcome text stays factual: submitted, loss reported, cancel requested, paid, denied, loss recorded, cancelled, reversed.
- Review existing privacy, retention and deletion policies for compatibility with public Discord attachments. Local deletion is not enough once photographs are published. Discord copies remain until CorpBot removes them.
- Photograph deletion from Discord must be durable and retryable, including during cargo access disablement.
- Delayed publication jobs must not republish deleted photographs.
- F18 wording remains subject to Josh's approval. Do not modify the public privacy page in Batches 1 through 6.

### Reviewer notifications

- Provide Dashboard reviewer alerts for delivery submissions, loss reports, cancellation requests, requested evidence received and overdue voyages.
- Avoid mass reviewer DMs.
- Keep reviewer-role pings out of the public submission forum.
- Evaluate a separate optional private reviewer notification channel as a future enhancement. It is out of scope for Batches 1 through 8.
- Resolve recipients efficiently and accurately. The discovery directory does not retain roles. Do not scan the full guild on each submission.
- Preserve authorization. Former reviewers must not access restricted information.

### Player notifications

- Preserve Dashboard and DM notifications for evidence requests, overdue voyages, payment, denial, reversal and resolved losses or cancellations.
- Include actual payment amounts in payment receipts.
- Avoid routine start, pause, resume and submission DMs.
- After Batch 6, warn after 60 seconds of confirmed voice or stream absence. Combine simultaneous voice and stream absence where practical. Distinguish confirmed absence from unknown coverage. Deduplicate. When attendance recovers, silently rearm the warning. Do not send a recovery notification. Pause stops the timer.

### Reliability

Address confirmed defects: forum tags, permissions, missing messages, thread recovery, duplicate prevention, overdue notification reliability, administrator-visible delivery failures, and inaccurate submission wording.

## Approved event matrix

Legend: Dash = Dashboard notification. DM = Discord DM of that same row. Ann = announcement channel. Forum = submission forum. Mention = reviewer role ping.

Each cell distinguishes existing behavior from planned behavior.

### Voyage started

- Existing: public announcement if configured. After Batch 3, that message stays current. No Dash, DM, forum, or mention. Player sees live Dashboard and Discord panel.
- Planned: same announcement conversation. No player DM. No forum thread. No reviewer alert.

### Voyage paused and resumed

- Existing: after Batch 3, announcement edit only. No channel reply. No Dash, DM, forum, or mention.
- Planned: same. No player DM.

### Voyage finished

- Existing: after Batch 3, announcement edit to finished. No forum thread yet.
- Planned: announcement stays current as finished. Still no forum thread until a reviewable submission.

### Missing voice or stream attendance

- Existing: live status on Dashboard and Discord panel. After delivered submit, a discretionary `attendance` finding may appear. No push notice.
- Planned: after Batch 6, one player warning after 60 seconds of confirmed absence. Unknown coverage does not warn. Recovery silently rearms. Findings and reviewer queue remain.

### Missing or unreadable evidence

- Existing: `calculator_missing` and `missing_photo` findings after delivered submit. No player or reviewer push notice.
- Planned: findings and queue only. Public posts must not claim compliance.

### Overdue voyages

- Existing: owner Dash + DM once. Reviewers see the flagged queue only. Sweep can lag up to a day. Flag is set before create.
- Planned: keep the owner notice. Add reviewer Dashboard alerts. Create the notice in the same transaction as the flag. Sweep at least hourly. Fix the 30-day copy.

### Delivery submitted

- Existing: forum post if configured, titled from the truncated body, text says submitted. After Batch 3, the announcement edits to submitted. No player or reviewer notice.
- Planned: create or recover one forum thread with approved title and embed. Edit the announcement. Reviewer Dashboard alerts. No player DM. Photographs only in Batch 7 with acknowledgement.

### Loss reported

- Existing: same forum enqueue as submit, still says submitted. After Batch 3, the announcement edits to loss reported. No reviewer notice. Photos not required.
- Planned: forum text and embed say loss reported. Reviewer Dashboard alerts. Loss remains possible without photograph acknowledgement. No player DM at report time.

### Cancellation requested

- Existing: after Batch 3, never-left cancel closes the announcement to cancelled and creates no forum thread. After-departure cancel request enqueues a forum post that still says submitted, and the announcement edits to cancel requested. No reviewer notice.
- Planned: immediate cancel closes the announcement and creates no forum thread. After-departure cancel request creates or recovers the forum thread, says cancel requested, edits the announcement, and alerts reviewers. Cancel remains possible without photograph acknowledgement.

### Evidence requested and subsequently provided

- Existing: player Dash + DM for request, clarify, and withdraw. Resolve sends no player notice. Player reply notifies no reviewer. Public forum unchanged.
- Planned: keep player notices. Keep the question off the public forum. After Batch 5, evidence received sends reviewer Dashboard alerts. Do not publish requested photographs.

### Payment approved

- Existing: owner Dash + DM without amount. Forum reply `Cargo run #N paid.` After Batch 3, the announcement edits to paid and omits the amount.
- Planned: player receipt includes the amount. Public thread receipt includes the amount. Edit starter outcome and announcement.

### Payment denied

- Existing: owner Dash + DM with player-facing reason. Forum reply `denied` without reason. After Batch 3, the announcement edits to denied and omits the reason.
- Planned: keep the player-facing reason on the private notice. Public thread says denied and omits the detailed reason. Edit starter and announcement.

### Payment reversed

- Existing: owner Dash + DM with amount taken back and reason. After Batch 3, the announcement edits to reversed and omits the amount and reason. Forum is still unchanged.
- Planned: keep the player notice. Public thread says reversed and the amount taken back, without the detailed reason. Edit starter and announcement.

### Loss recorded and cancellation resolved

- Existing: owner Dash + DM with reason. Forum reply `loss recorded` or `cancelled`. After Batch 3, the announcement edits to the same factual outcome. Immediate never-left cancel sends no player notice.
- Planned: keep player notices. Public thread shows the outcome only. Edit starter and announcement. Immediate cancel still needs no reviewer.

## Reviewer recipient resolution

Do not scan the full guild on each submission. Do not add roles to the discovery directory.

Maintain a cargo-only reviewer roster:

- Rows: `guild_id`, `user_id`, sources `owner` / `administrator` / `reviewer_role`, `updated_at`.
- Seed and rebuild in the background when cargo is enabled, the reviewer role changes, Administrator permissions change, or a periodic refresh runs. A rebuild may list guild members once and must read roles from that Discord payload. The current member lister drops roles and cannot be reused unchanged.
- Keep the roster current from `guildMemberAdd`, `guildMemberUpdate`, and `guildMemberRemove`. Role changes must update the cargo roster even though the discovery directory ignores roles.
- Owner comes from the guild record. Administrators are members whose roles include Administrator. Reviewer-role members match `reviewerRoleId`.
- On a reviewable event, read the roster and create Dashboard alerts.
- Before creating an alert, and again when a reviewer opens a cargo reviewer notification or voyage, re-check live capabilities with the existing member lookup. That is one member read, not a guild scan.
- Former reviewers receive no new alerts. A leftover notification must not grant reviewer voyage data. Existing `getForViewer` authorization stays in force.
- If Discord cannot confirm membership, skip that recipient and retry later. Do not guess.

### Wallets and economic participation

Reviewer notification delivery must not inadvertently create wallets or economic participation.

- A reviewer alert is not a payment, membership, employment, or wallet event.
- `notifications` currently has `FOREIGN KEY (guild_id, recipient_user_id) REFERENCES universe_members (guild_id, user_id)`.
- `ensurePersonUnlocked` creates a `universe_members` row and a zero-balance `user_wallet`. Do not call it to make a reviewer eligible for a Dashboard alert.
- Batch 5 must satisfy the notification foreign key without creating a wallet, or change the notification path so a reviewer alert does not require economic participation.
- Inserting `discord_users` identity cache is allowed if needed for display. Creating `accounts`, balances, company membership, or work eligibility is not.
- A DM must not create a wallet by itself. Reviewer alerts must not send DMs.

## Publication rules

Until Batch 7:

- Public forum posts contain the embed and later outcome receipts only.
- No photographs.
- No public-photo disclosure.
- No privacy-page claim that photographs are published.

After Batch 7:

- Ordinary photographs publish only with current guild acknowledgement.
- Photographs publish in chronological order.
- Calculator and cargo-amount evidence are included when they are ordinary submission photographs.
- Discord limits: 10 attachments per message, default 20 MiB per file, 25 MiB max request. Cargo photos are stored at 4 MB or less. Batch by count and request size. Overflow continues in the same thread.
- Loss reports still need no photographs.

Public posts never include:

- View voyage button
- Reviewer-role mention
- Compliance checklist
- Attendance breakdown
- Witness identities
- Declarations
- Suspected violations
- Reviewer notes
- Evidence-request text
- Detailed denial or reversal reasons
- Reviewer-only attachments
- Requested-evidence photographs

## Privacy boundaries

- Authorized player and reviewer notifications may include a private Dashboard voyage link.
- Public Discord posts must not include a Dashboard voyage button or rely on community members opening the private voyage page.
- Player display name and avatar are planned public embed fields.
- Player-facing denial, loss, close, and reversal reasons stay on the player's private notice.
- Attendance intervals, witnesses, stream links, and verification notes stay private and follow existing retention.
- Photograph publication disclosure and privacy-page additions are drafted below and must not ship before Batch 7 and F18 approval.

### Draft acknowledgement wording

Do not ship until Batch 7.

> If you allow public voyage photographs for this server, CorpBot may publish your ordinary voyage photographs with the public cargo submission log. This choice stays in place for later voyages until you withdraw it or the publication policy changes. Loss reports and cancellation requests can still be sent without this permission. Reviewer files, requested extra evidence, attendance details, witnesses, declarations, and review notes stay private. See Privacy.

### Draft privacy-page additions

Do not ship until Batch 7 and F18 approval.

> When you submit a cargo voyage, report a loss, or ask a reviewer to close a cancellation, CorpBot posts a public voyage log in the server's cargo submission forum. That post can include your display name, avatar, vessel, company if recorded, route, cargo, distance, maximum speed, and outcome.
>
> Ordinary voyage photographs are published only if you have a current public-photograph acknowledgement for this server. CorpBot does not publish those photographs retroactively for earlier voyages. Reviewer attachments, photographs sent only because a reviewer asked for more evidence, attendance intervals, witness names, declarations, suspected violations, reviewer notes, and detailed denial reasons are not published.
>
> Public Discord photographs are removed when the matching voyage photos are deleted: 90 days after a closed voyage, 120 days after a voyage that is never submitted, 90 days after cargo access is switched off while a voyage is unfinished, or when you ask for your photos to be deleted. That Discord deletion is retried until it succeeds, including while cargo access is off. CorpBot cannot delete copies that other people saved from Discord.

## Implementation decisions

- Each batch is independently deployable.
- Do not ship disclosures describing functionality that is not yet enabled.
- Public forum posts have no View voyage button.
- Thread reconciliation uses the internal voyage id, not a Dashboard URL.
- Photograph acknowledgement is per player, per guild, versioned, and separate from image-scan consent.
- Loss and cancel do not require photograph acknowledgement.
- Historical photographs are not published retroactively.
- Attendance recovery is silent.
- Reviewer alerts are Dashboard-only.
- Reviewer alerts must not create wallets or economic participation.
- Photograph deletion continues while cargo access is off.
- Payment, gameplay rules, and authorization stay unchanged.
- Optional private reviewer notification channel is a future enhancement only.
- Live Discord QA stays unauthorized until explicitly approved.
- F18 remains pending user approval.

## Outstanding defects

These remain in runtime code after Batch 3 unless marked closed.

| ID | Defect | Planned batch |
| --- | --- | --- |
| N1 | Forum title is the truncated starter body, including a cut-off Dashboard URL. | 4 |
| N2 | Loss and cancel-request forum posts say `submitted`. | 4 |
| N3 | Tag gate treats any available tags as required. | closed in Batch 2 |
| N4 | Cargo forum permission checks are hardcoded true. | closed in Batch 2 |
| N5 | Settings save does not validate forum type, tags, or bot permissions. | closed in Batch 2 |
| N6 | Overdue copy says "more than 30 days" while the rule is `>= 30 days`. | closed in Batch 2 |
| N7 | `sweepOverdue` sets `overdue_notified` before creating the notice. | closed in Batch 2 |
| N8 | Overdue sweep runs only at startup and every 24 hours. | closed in Batch 2 |
| N9 | Missing announcement recovery can post a replacement without Manage run. | closed in Batch 2 |
| N10 | Deleted or duplicate forum threads are not reconciled by internal id. | closed in Batch 2 for recovery; Batch 4 still owns embed footer presentation |
| N11 | Crash after Discord create and before id persist can duplicate posts. | closed in Batch 2 by marker search and event keys |
| N12 | Failed outbox jobs are invisible to Administrators. | closed in Batch 2 |
| N13 | Archived threads are not unarchived before edit or reply. | reply unarchive closed in Batch 2; starter edit remains Batch 4 |
| N14 | Reverse updates neither forum nor announcement. | announcement closed in Batch 3; forum remains Batch 4 |
| N15 | Submit, loss, cancel, and decisions do not update the announcement. | closed in Batch 3 |
| N16 | Immediate never-left cancel leaves the announcement open. | closed in Batch 3 |
| N17 | Pause and resume post extra channel replies. | closed in Batch 3 |
| N18 | Reviewers receive no Dashboard alert for reviewable events. | 5 |
| N19 | Payment notices omit the amount. | 6 |
| N20 | No prolonged confirmed-absence warning. | 6 |
| N21 | F14 tests enqueue some forum jobs by hand instead of using domain submit, loss, cancel, and decision. | 4 |
| N22 | Public photograph publication, acknowledgement, and Discord deletion are unimplemented. | 7 |

## Dependencies and configuration

- Per-guild cargo settings: `reviewerRoleId`, `announcementChannelId`, `forumChannelId`, `forumTagIds`. Defaults are unset.
- Missing announcement channel: no public start or later announcement updates.
- Missing forum channel: no submission thread. The voyage still succeeds.
- `PUBLIC_WEB_ORIGIN` is used for authorized Dashboard links. It is not the public forum reconciliation key.
- `cargo:access` defaults to off and holds ordinary cargo posts and cargo DMs.
- Photograph deletion jobs, once Batch 7 exists, must not be held by access off.
- Bot permissions: View Channel, Send Messages, Read Message History. Embed Links for announcement embeds. Send Messages in Threads for replies. Attach Files only after Batch 7. Manage Threads if a locked thread must be unarchived.
- Forum create needs `SEND_MESSAGES`. `CREATE_PUBLIC_THREADS` is ignored.
- Applied tags max 5. Require a tag only when the forum has `REQUIRE_TAG`.
- Guild Members intent and member list access are needed to rebuild the reviewer roster. Per-submission guild scans are not allowed.
- Discovery directory completeness is not sufficient for reviewer alerts because roles are not stored.
- Live Discord, Netlify, Cloudflare, and Pi checks remain unauthorized until explicitly approved.

## Discord API constraints

- Forum thread name: 1 to 100 characters.
- Message content: 2000 characters. Up to 10 embeds and 6000 embed characters. Up to 10 attachments. Default 20 MiB per file. 25 MiB max request.
- The bot can edit only its own starter message.
- Archived threads reject edits until unarchived. Sending a reply auto-unarchives an unlocked thread. Editing does not.
- Message edit must resupply the attachments to keep. Omitting a file removes it.
- Link buttons can open a URL. Public forum posts must not use a View voyage link button.
- Community replies remain allowed.

## Implementation batches

### Batch 1 — Notification policy and documentation

Status: done.

- Record the approved policy in `SPEC.md` and `CORPBOT_NOTIFICATIONS_SPEC.md`.
- Create this checklist.
- Reconcile `docs/CARGO-REMEDIATION-CHECKLIST.md` without losing historical rows.
- Do not change runtime behavior or the public privacy page.

Acceptance: a fresh agent can recover approved decisions, existing versus planned behavior, outstanding defects, batch order, and validation rules from repository docs alone.

### Batch 2 — Delivery reliability and failure recovery

Status: done.

- Real `REQUIRE_TAG` and live permission preflight. Attach Files is required only after Batch 7.
- Settings save validates forum type, tags, and bot permissions.
- Recover missing announcement messages and restore Manage run.
- Recover missing or duplicate forum threads by internal voyage id once Batch 4 stores that id. Until then, recovery may use stored ids and must not create a second thread for the same voyage.
- Unique outbox identity per voyage event.
- Unarchive before reply.
- Overdue flag and notice in one transaction. Sweep at least hourly. Fix the 30-day copy.
- Administrator-visible failed jobs with last error and retry.
- Wake outbox and DM workers after cargo mutations.

Acceptance: optional unused tags do not block create; `REQUIRE_TAG` with no tag is reported; missing announcement recovers once; overdue notice is retried if create failed; Administrators can see and retry a failed job; voyage save still succeeds if Discord delivery fails.

### Batch 3 — Announcement lifecycle

Status: done.

- Edit one announcement through every approved state, including immediate cancel, pay, deny, and reverse.
- Remove pause and resume channel replies.

Acceptance: one stored announcement message covers the lifecycle. Immediate cancel closes it. Missing message recovers once.

After the Batch 3 embed refinement, the announcement is a compact embed with player identity, route, vessel, propulsion, status color, voyage footer, and Manage run or View run.

### Workstream — Cargo affiliation and treasury contributions

Status: pending planning. Scheduled between Batches 3 and 4.

A later product requirement adds cargo run affiliation and configurable company treasury contributions. A future announcement may include the affiliated company name beneath the vessel information. Implementation and detailed policy decisions wait for a dedicated planning pass. Do not start that work as part of Batch 3 or Batch 4.

### Batch 4 — Forum threads, embeds and receipts

Status: pending.

- One thread on submit, loss, and cancel-request.
- Concise title, embed, internal footer id, starter edits, public outcome receipts.
- No public View voyage button. No photographs.
- Dashboard Open Discord thread when a thread id exists.
- Accurate loss and cancel-request wording.

Acceptance: domain submit, loss, cancel, approve, deny, and reverse reuse one thread; title identifies voyage, vessel, and route; public posts omit private fields and Dashboard buttons; authorized users can open the Discord thread from the Dashboard.

### Batch 5 — Reviewer Dashboard notifications

Status: pending.

- Cargo reviewer roster, event-driven updates, background rebuild, live re-check.
- Dashboard alerts for submit, loss, cancel-request, evidence received, and overdue.
- No mass reviewer DMs. No public role pings.
- No wallet or economic participation created by alert delivery.
- Former reviewers receive no new alerts and cannot open restricted voyage data.

Acceptance: current reviewers receive Dashboard alerts; a per-submit guild scan does not occur; a former reviewer is denied restricted data; no reviewer DM is queued; no wallet is created for a reviewer who had none.

### Batch 6 — Player notifications and attendance warnings

Status: pending.

- Payment and reversal notices include amounts.
- 60-second combined confirmed-absence warning.
- Unknown coverage does not warn.
- Recovery silently rearms. No recovery notification.
- Pause stops the timer.

Acceptance: 59 seconds does not warn; 60 seconds of confirmed absence warns once; simultaneous voice and stream absence combine; unknown does not warn; recovery sends nothing and a later gap may warn again.

### Batch 7 — Public photographs, disclosure and retention

Status: pending. Privacy-page claims also need F18 approval.

- Persistent per-player per-guild versioned acknowledgement, separate from image-scan consent.
- Publish ordinary photographs only with current acknowledgement.
- Loss and cancel remain possible without that acknowledgement.
- No retroactive publication of historical photographs.
- Durable Discord deletion, including during access disablement.
- Delayed publication jobs refuse deleted or ineligible photos.
- Ship disclosure only in this batch. Ship privacy-page publication claims only after F18 approval.

Acceptance: acknowledgement persists across voyages and is required again after a material policy-version change; loss without acknowledgement still posts the embed without photos; historical voyages are not backfilled; deletion retries while access is off; a stale publication job does not restore deleted photographs.

### Batch 8 — Live Discord QA

Status: unverified and unauthorized.

Run only after explicit approval and after the batches under test are deployed. Skip photo steps until Batch 7 is deployed. Mocks are not proof.

## Representative Discord examples

Announcement after start:

```text
[Avatar] Bea
Oconomowoc → Milwaukee
Kestrel · Steam

Underway

Voyage #12
[Manage run]
```

The same announcement is edited in place. After submission or close, the button becomes View run.

```text
Paused                 grey     [Manage run]
Finished               grey     [Manage run]
Awaiting review        grey     [View run]
Cancellation requested grey     [View run]
Paid                   green    [View run]
Loss reported          red      [View run]
Payment denied         red      [View run]
Loss recorded          red      [View run]
Cancelled              red      [View run]
Payment reversed       red      [View run]
```

Forum title:

```text
#12 · Kestrel · Oconomowoc → Milwaukee
```

Forum starter embed before Batch 7, or without photograph acknowledgement:

```text
Author: Bea
#12 · Submitted
Vessel: Kestrel · Steam
Company: North Harbor Freight
Route: Oconomowoc → Milwaukee
Cargo: Coal · 150,262
Distance: 37.4 km
Max speed: 14.1 kn
Outcome: Awaiting review
Footer: CorpBot cargo · v0123456789abcdef01234567
```

Public payment receipt:

```text
Paid 605 $MH
```

Player payment notice:

```text
Cargo run #12 was paid. 605 $MH was credited.
View voyage
```

Combined absence warning:

```text
Cargo run #12: voice and livestream have been missing for more than 60 seconds.
```

## Validation requirements

Docs-only Batch 1: no runtime tests. Do not run the full suite solely for this documentation batch.

During later development, follow `AGENTS.md`:

- Focused tests for the files being changed.
- After an intermediate batch, matching package tests and typecheck.
- Playwright when browser behavior changes.
- Payment, permission, and retention batches need the matching comprehensive checks at that milestone.
- Before merge: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, and `pnpm --filter @corpbot/web test:e2e`.

Required automated coverage by later batch:

- Domain-path forum lifecycle, not hand-enqueued jobs.
- Title, embed fields, internal footer id, no public Dashboard button.
- Dashboard Open Discord thread.
- Announcement single-message lifecycle, embed fields, status colors, Manage run or View run, and recovery independent of the button label.
- Reviewer roster updates, no per-submit guild scan, former-reviewer denial, no wallet creation.
- Player payment amount.
- Absence grace, combined warning, silent rearm.
- Overdue once and transactional.
- After Batch 7: acknowledgement, photo eligibility, deletion durability, stale publication skip.
- Access-off holds ordinary posts and cargo DMs, and does not hold photograph deletion.

Do not treat mocks as live Discord, Netlify, Cloudflare, or Pi proof.

## Numbered live QA script

Unverified and unauthorized until explicitly approved. Run only after authorized deploy of the batches under test.

1. Confirm bot permissions for the announcement channel and forum. Attach Files is required only after Batch 7.
2. Start a voyage. One announcement appears. No forum thread. No player DM.
3. Pause, then resume. The same announcement edits. No extra replies.
4. After Batch 6: leave voice under 60 seconds and return. No warning.
5. After Batch 6: leave voice or stream over 60 seconds. One combined warning if both are absent. Return. No recovery DM. A later gap may warn again.
6. After Batch 6: unknown coverage sends no warning.
7. Finish. Announcement shows finished. Still no forum thread.
8. Submit a delivered voyage. One forum thread appears with the approved title and embed. No View voyage button. Footer contains the internal voyage id.
9. After Batch 7: submit with current acknowledgement. Ordinary photos appear in order. Submit or report loss without acknowledgement. Thread and embed appear, photographs do not.
10. Community members can reply. No reviewer-role ping.
11. After Batch 5: each current reviewer gets a Dashboard alert and no reviewer DM. A former reviewer gets no new alert.
12. Dashboard Open Discord thread opens the same thread. An unrelated member still cannot open the private Dashboard voyage.
13. Request extra evidence. Player gets Dashboard + DM. Public thread does not show the question or request photos.
14. Player supplies requested evidence. After Batch 5, reviewer gets a Dashboard alert.
15. Approve payment. After Batch 6, player receipt includes the amount. Thread and announcement show paid.
16. Deny with a reason. Player sees the reason. Public thread says denied and omits the reason.
17. Report a loss with no photographs and without photo acknowledgement. Thread says loss reported.
18. Cancel before leaving port. Announcement closes. No forum thread.
19. Cancel after departure. Thread says cancel requested.
20. Reverse a payment. Public thread shows reversed. Player notice includes the amount taken back.
21. Archive the thread, then post a later outcome. CorpBot updates the same thread.
22. Delete the forum thread, then trigger a later outcome. CorpBot recovers by internal id and does not create two threads.
23. Remove a required bot permission and submit. Voyage saves. Administrators can see and retry the failed delivery.
24. Optional unused forum tags do not block create. `REQUIRE_TAG` with no selected tag is reported.
25. Close DMs and trigger a payment notice. Dashboard notice remains.
26. After Batch 7: retention or photo deletion removes Discord attachments, including while cargo access is off. A delayed publication job does not restore them.
27. Attendance, witnesses, declarations, reviewer notes, and denial reasons never appear in the public thread.

## Validation log

| Date | Batch | Commands | Result |
| --- | --- | --- | --- |
| 2027-01-02 | 1 | Docs review only. No runtime tests required. | Policy recorded in `SPEC.md`, `CORPBOT_NOTIFICATIONS_SPEC.md`, this checklist, and the remediation-checklist reconciliation. Public privacy page unchanged. Live Discord not exercised. |
| 2027-01-02 | 2 | `pnpm --filter @corpbot/pi exec vitest run test/cargo-batch2-delivery.test.ts` then full `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm --filter @corpbot/web test:e2e` | Passed. Shared 66, web 223, Pi 572, Playwright 76. Live Discord not exercised. |
| 2027-01-02 | 2 review | Post-implementation review of Batches 1 and 2. Focused `cargo-batch2-delivery`, `delivery`, `cargo-outbox`, `cargo-discord`, `cargo-batch3-discord`, `cargo-rollback`. Then `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm --filter @corpbot/web test:e2e`. | Passed after review fixes. Shared 66, web 223, Pi 586, Playwright 76. One unrelated `governance.test.ts` attestation-expiry flake passed on re-run. Live Discord not exercised. |
| 2027-01-02 | 2 close | Targeted checks: pause → resume → pause reply recovery, including crash before `discord_id` persist; migration 0026 against master `d67dbb49c38931c54bdb7ed211a6c1c436c4935f`. Focused `cargo-batch2-delivery` and `cargo-rollback`. Then `pnpm --filter @corpbot/pi typecheck` and `pnpm --filter @corpbot/pi exec vitest run`. | Passed. Pi typecheck clean. Pi 589. Live Discord not exercised. |
| 2027-01-02 | 3 | Focused `announcement`, `cargo-batch3-announcement`, `cargo-batch2-delivery`, `cargo-discord`, `cargo-outbox`. Then `pnpm --filter @corpbot/pi typecheck` and `pnpm --filter @corpbot/pi exec vitest run`. Then `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm --filter @corpbot/web test:e2e`. | Passed. Shared 66, web 223, Pi 597, Playwright 76. Live Discord not exercised. |
| 2027-01-02 | 3 embed | Focused `announcement`, `cargo-batch3-announcement`, `cargo-batch2-delivery`, `cargo-discord`, `cargo-batch3-discord`, `cargo-batch5-integration`. Then `pnpm --filter @corpbot/pi typecheck`, `pnpm lint`, and `pnpm --filter @corpbot/pi exec vitest run`. | Passed. Pi typecheck and lint clean. Pi 601. Live Discord not exercised. |

## Batch 2 implementation notes

- Migration `0026_cargo_delivery.sql` adds `cargo_runs.forum_starter_message_id` and `cargo_outbox.event_key` with a partial unique index.
- Domain start, pause, resume, finish, submit, loss, cancel-request, and review outcomes enqueue with stable event keys.
- Forum content now appends `CorpBot cargo · {runId}` so recovery can find a thread before Batch 4 embeds exist. Current titles and `submitted` wording are unchanged.
- Pause and resume announcement replies append `CorpBot cargo event · {eventKey}` so a later identical `#N paused.` or `#N resumed.` cannot claim an earlier unclaimed reply.
- Settings PATCH validates channel type, real `REQUIRE_TAG`, tag membership, tag count, and live bot permissions when Discord inspection is available.
- Administrators can list waiting delivery jobs at `GET /cargo/delivery` and retry failed or held jobs. The cargo settings Advanced section shows those jobs.
- Attach Files is still not required. Photograph publication remains Batch 7.
- Live Discord permission and recovery behavior is unverified.

## Batch 2 post-implementation review

Independent review of the uncommitted Batch 1 and 2 diff. Confirmed defects were fixed in place. Later batches were not started.

Closed in the review:

- Discord lookup failures were treated as confirmed absence, so a timeout could create a second announcement or forum thread.
- Announcement recovery searched only the latest 50 messages. Archived forum recovery fetched one page and ignored `hasMore`.
- A failed starter fetch skipped that thread and could create a duplicate.
- Announcement send treated a missing inspection as permission to post.
- `announce_reply` recovery could post the reply text as a new announcement, or mark the reply job sent with the announcement id.
- `announce_edit` recovery could store a found announcement and mark the job sent without applying the edit.
- Crash after Discord accepted a reply and before `discord_id` was stored posted the reply again.
- Content-only reply recovery could mark a later pause or resume job sent by claiming an earlier unclaimed reply with the same `#N paused.` or `#N resumed.` text. Keyed announcement replies now include the durable event key.
- Administrator retry left `attempts` at 8, so the next failure immediately failed the job again.
- Forum channel change without `forumTagIds` could persist tags from the previous forum.
- Cargo DM hold incremented attempts and could exhaust the DM budget while access was off.
- Outbox hold could update a job that was no longer pending. Sweep recovery could reset an in-flight send. Overlapping sweeps were possible.
- Settings save treated a missing channel and a Discord outage as the same 503. Inspection now throws on transient Discord errors. Save returns 503 for inspection failure and 422 when the channel is confirmed missing. Before bot login, inspection fails closed with 503.

## Remaining limitations after Batch 2

- Live Discord announcement, forum, permission, archive, and recovery checks remain unauthorized.
- Forum titles, embeds, starter edits, and accurate loss/cancel wording remain Batch 4.
- Pause and resume extra announcement replies were removed in Batch 3.
- Locked archived threads cannot be unarchived without Manage Threads; those jobs retry and can fail.
- Settings validation is skipped in tests that do not provide Discord inspection.
- Recovery search walks announcement history, archived forum pages, and reply history. A very large channel can make a recovery sweep slow on the Pi. Live Discord pagination and archived starter reads remain unverified.
- Historical outcome-only forum starters may not contain the voyage id or Batch 2 marker. Those threads are not recovered by marker search.
- Keyed announcement replies recover by bot author, exact content including `CorpBot cargo event · {eventKey}`, and unclaimed `discord_id`. Jobs with no event key still match content only. Two identical unclaimed unkeyed replies can still confuse that match.
- `sweepOverdue` loads unfinished unnotified voyages every 30 seconds with `SELECT *`. That is acceptable for current cargo volume and was not rewritten.
- Delivery list uses the 30-second capability cache. Retry uses a fresh Discord check.
- The cargo settings page loads delivery jobs only after settings load. While `cargo:access` is off, settings return 503, so the Advanced delivery list is hidden even though the delivery API remains available to an Administrator.
- `cargo-rollback.test.ts` keeps the historical pre-cargo binary check and also opens a 0026 database with current master `d67dbb49c38931c54bdb7ed211a6c1c436c4935f`.
- Recovery search throws on timeout, Discord 5xx, or inconclusive pagination. The outbox then retries and does not create a replacement. A duplicate remains possible only when Discord already accepted the post, the id was not stored, and a later search completes and reports that the post is absent. The sender then treats that miss as confirmed absence and posts again. That miss can happen if the original announcement has no readable Manage run button, a historical forum starter has no voyage id or Batch 2 marker, or a reply's stored content does not match the search text.
- F18 and the public privacy page are unchanged.

## Batch 3 implementation notes

- One stored announcement is edited through start, pause, resume, finish, submit, loss report, cancel request, immediate cancel, pay, deny, loss recorded, cancellation close, and reverse.
- Pause and resume no longer enqueue `announce_reply`. A leftover pending reply job is marked sent without posting.
- Announcement copy is a compact embed: player avatar and display name, full route, vessel and propulsion, current status, and `Voyage #N`. Amounts, denial reasons, Dashboard URLs, event keys, and voyage ids stay out of the announcement.
- The button is Manage run while the player can still manage the voyage, then View run. Recovery matches `cg:open:{runId}` and does not depend on the visible label.
- Delivery renders the live voyage at send time and re-reads after Discord accepts the edit. A delayed start, retry, or older edit cannot restore an earlier status.
- Missing announcements still recover by the voyage button or one replacement. The replacement uses the current embed. Historical plain-text announcements are edited into the embed.
- Announcement delivery requires Embed Links. Missing permission fails the job and leaves the voyage saved.
- Historical `announcement_message_id` values stay in place until that message is confirmed missing.
- Discord delivery failure still leaves the voyage and payment committed.
- Forum titles, embeds, receipts, reviewer alerts, player amount notices, and photographs remain later batches.
- Live Discord announcement checks remain unverified.

## Remaining limitations after Batch 3

- Live Discord announcement, forum, permission, archive, and recovery checks remain unauthorized.
- Forum titles, embeds, starter edits, accurate loss/cancel wording, and reverse forum updates remain Batch 4.
- Public announcements omit payment amounts. Forum receipts and player notices add amounts in Batches 4 and 6.
- Locked archived threads cannot be unarchived without Manage Threads; those jobs retry and can fail.
- Recovery search throws on timeout, Discord 5xx, or inconclusive pagination. The outbox then retries and does not create a replacement.
- A recovered announcement still depends on a readable `cg:open` button. A historical announcement that lost that button may not be found. The visible Manage run or View run label is ignored.
- Affiliated company names are not shown on announcements until the affiliation workstream is planned and implemented.
- F18 and the public privacy page are unchanged.

## Remaining ambiguities

- Batch 5 must choose the exact non-wallet path that satisfies the `notifications` foreign key. The approved constraint is that reviewer alerts must not create wallets or economic participation. `ensurePersonUnlocked` is forbidden for that path.
- The public-photograph policy version identifier and the exact material-change rule are not yet numbered. Batch 7 must define the first version and what counts as a material publication-policy change.
- Company display depends on adding company to the voyage snapshot. Current snapshots omit company. Cargo affiliation and treasury contributions are a separate workstream between Batches 3 and 4 and still need a planning pass.
- M1–M7 in the remediation checklist were never enumerated there. This file's numbered live QA script is the replacement script and remains unauthorized.
- Finding internal notes still live in the main database. That historical remediation limitation is unchanged.

## Out of scope

- Optional private reviewer notification channel.
- Mass reviewer DMs.
- Public reviewer-role pings.
- Public View voyage buttons.
- Publishing reviewer attachments or requested evidence.
- Retroactive publication of historical photographs.
- Changing payout rules, self-review rules, or ledger behavior.
- Public privacy-page edits before F18 approval and Batch 7.
- Live Discord sends without explicit approval.
