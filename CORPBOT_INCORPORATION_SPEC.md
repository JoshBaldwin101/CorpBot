# CorpBot incorporation and public corporation profiles

## Assignment for Cursor

Prepare an implementation plan against the current checkout using this specification. CorpBot helps Discord communities organize themselves. Founding should give a group a visible identity, a treasury and a place for people to approach it. The first release succeeds when a founder can preview the cost, incorporate once, and share a recognizable corporation listing whose discussion survives a change of leadership.

## Product vocabulary

Corporation is the single organization type in CorpBot. Use “corporation” and “corporations” throughout the plan, Discord commands and options, responses, errors, help, forum templates, website, settings and user documentation. Audit existing flows as well as newly written copy. Treat legacy identifiers in the baseline as implementation details. Keep existing data, receipt keys and working links compatible. Leave member-chosen names and server-authored content intact.

## Repository baseline

Reviewed JoshBaldwin101/CorpBot, master at 71471dfd36a3b7ee4f734ee778f42b3bb654c070. Recheck anything changed since this revision.

| Area | Current behavior and extension point |
| --- | --- |
| Corporation domain | apps/pi/src/domains/companies.ts already creates a guild-scoped private corporation, assigns founder and CEO, creates active membership, issues 100 common shares to the founder, opens a zero-balance treasury, and writes an audit event and replay receipt inside withImmediate. The value 100 appears in issuance, holdings, invariant checks and the result. |
| Money | apps/pi/src/domains/ledger.ts provides postBalanced, safe-integer balance checks and replay protection. Migration 0001 already defines company_treasury and system_sink. Existing deposit and pay actions move cash. |
| Discord | apps/pi/src/bot/definitions.ts, execute.ts and client.ts are the command and interaction integration points. Migrate the existing global `/company` family to `/corporation` through the existing registration path. Carry over every subcommand and update dispatch and user-visible option names together. Reconcile the obsolete registration so users see one family. |
| Admin settings | packages/shared/src/settings.ts defines companiesEnabled, guild defaults and patch validation. Extend the existing settings domain, SQLite persistence and authenticated Manage Server web form in apps/web/src/routes/pages.tsx. |
| Website | Corporation list and detail pages exist. Update the existing empty-state command hint to `/corporation create`. Extend existing Pi reads, packages/shared/src/api.ts contracts and web pages. Preserve the distinction between the server directory and the viewer’s portfolio. |

## Founding experience

1. An admin configures the filing fee, minimum starting capital, and destination forum in the existing server settings. Use server currency formatting everywhere. Both amounts accept zero and whole currency units. Reject unsafe amounts and unsafe totals. Proposed migration defaults are zero for both and an unset forum, preserving existing servers’ ability to incorporate until admins configure them. Display clearly when Discord publication is disabled. For configured forums validate the destination belongs to this guild, is a forum and permits the bot to post with attachments. Recommend Gallery View during setup.
2. A member invokes /corporation create with the existing name argument. Offer an optional logo or flag upload, short introduction and opening deposit. Default the deposit to the guild minimum. Keep the first version Discord-first for creation and branding, with administration and corporation profiles on the web. A missing logo should never block founding.
3. Show a private preview with the corporation name, filing fee, treasury deposit, total personal debit, and remaining wallet balance. Explain that the founder becomes CEO and owns all 1,000 initial common shares. Offer Confirm and Cancel. An insufficient balance should show the shortfall. Cancel or timeout spends nothing. Bind the confirmation to the initiating user, guild and exact terms. Requote if the configured costs or destination change before confirmation.
4. Confirm once. Return the corporation name and a link to its Discord post when available, otherwise link to its web profile and state publication status. The post is public within the configured forum’s audience. The corporation starts privately held. The term “private” on the profile refers to share listing status.

## Ownership and money

Use a single founding-share constant of 1,000 for newly created corporations. One share initially represents 0.1%. Use recorded holdings and issued totals in reads. Preserve existing corporations’ issued counts, ownership, receipts and balances. A member joining earns no shares. Existing corporation pay stays cash-only. Future capital raising can issue new shares for cash paid into the treasury. Selling a shareholder’s existing stake pays that shareholder. Issuance, share trading, IPOs, voting and compensation changes belong to later work.

Extend the existing create transaction. Debit the founder for fee plus deposit, credit the guild system sink for the fee and the new treasury for the deposit. Skip zero entries and bypass the monetary posting entirely when both amounts are zero. Example with a wallet of 700, fee of 200 and deposit of 400: wallet ends at 100, sink increases by 200, treasury opens at 400. Record the charged amounts, initial share count, profile and publication intent with incorporation. Failed validation, duplicate name or insufficient funds rolls back all writes.

Use the same logical request ID for repeated Confirm clicks, independent of Discord’s distinct button interaction IDs. Recheck guild membership, companiesEnabled, quote and balance when committing. Replay a completed request before testing mutable conditions. Preserve existing operation receipts and their historical meaning. Use the existing ledger and audit conventions. Extend overview breakdown handling if the new transaction would otherwise show a misleading label or amount.

## Public forum identity

Create one bot-authored post per corporation in the admin-selected forum. Use the corporation name as its title. The starter message contains the corporation intro, founder or CEO identified by role, a web profile link, and the logo as its sole image attachment. Suppress unintended mentions and link previews that compete with the logo. A corporation with no logo gets a text listing. The thread is where members and outsiders can talk to the corporation. Individual DMs handle private conversations. Dedicated private rooms and paid title emojis are future features.

Give the current CEO a /corporation profile-edit action for the introduction and logo. Authorize against the current guild-scoped CEO record on every edit. CorpBot owns the starter message, so the original founder’s Discord account is never needed for a rebrand. Edit that message in place. Replace its attachment when the logo changes, retain it on text-only edits, and preserve the thread URL and replies. `remove-logo` is an optional boolean on that edit and defaults to off. When it is on, remove the current logo. A new logo replaces the current one. Reject an edit that supplies both, and reject an edit that changes nothing. Omitted fields stay as they are. Keep the logo free to upload and change. Web detail and directory entries should reflect the same corporation identity. Add a simple name search to the existing guild directory if absent.

Store stable logo bytes or a durable managed asset reference together with the profile. Avoid depending on a transient Discord upload URL as the corporation’s only copy. A small validated image stored alongside existing Pi-backed data is a reasonable implementation choice. Set a modest documented size limit, accept common static PNG/JPEG/WebP files, validate decoded format and dimensions, and serve with an appropriate image content type. Follow existing guild access boundaries and BFF route allowlisting for web reads. Show fallback initials when an image is missing.

## Delivery and recovery

Add a forward SQLite migration following 0002. Check the schema representation in apps/pi/src/db/schema.ts alongside SQL. Store forum configuration per guild and publication state per corporation, including the destination, thread/starter identifiers, last successful profile revision and any actionable failure. Existing corporations remain available on the web. Allow an authorized explicit publish action for a legacy or previously unconfigured corporation. Changing the guild destination applies to future publications.

Profile changes refresh an existing forum listing. Do not offer a Discord command that publishes by hand. An admin can still publish a corporation that has no listing. Commit financial changes and publication intent atomically, then call Discord outside SQLite’s transaction. A timeout, missing permission or restart after incorporation must never charge again. Resume pending work on startup. Prevent parallel publishes for the same corporation. Put the stable corporation profile link in the starter message so an ambiguous create outcome can be reconciled before retrying. If the bot cannot establish whether Discord already created the thread, expose a repair state and permit linking the verified existing bot-authored post. Avoid silently creating duplicates. Coalesce stale logo updates so a delayed retry cannot restore an older logo. If a forum or thread was deleted or locked by moderation, surface the issue to an admin and require an explicit repair decision.

## Acceptance and verification

- Inspect the registered command payload and rendered copy. Confirm the picker shows only `/corporation`, its subcommands dispatch correctly, and built-in help, errors and web pages consistently use corporation terminology.
- Cover fee-only, deposit-only, both-positive and free creation. Assert exact balances, sum of ledger entries, founder membership, share totals and audit/receipt consistency. Race a repeated confirmation and two requests for the same name. Verify a changed quote requests fresh confirmation.
- Migrate a populated database containing a 100-share corporation. Its detail and holdings still agree. A newly created corporation reports 1,000 in both Discord and web views.
- Verify guild isolation, settings authority, attachment limits, unauthorized edits and a change of CEO. The successor can edit the same profile. The former CEO loses access.
- Exercise publication failure, restart and delayed response with the Discord adapter stubbed. Verify one debit and recovery of the correct corporation/post mapping. Keep routine tests offline.
- Do one real client check in a designated test forum with permission. Publish logo A, add a member reply, then replace A with B through the CEO action. Reopen Gallery View and verify the card shows B, the link still opens the same thread, and the reply survives. Also check adding a first logo to a text-only listing. Discord documents starter-message media and message attachment replacement, but the refreshed gallery card is a client behavior that needs this check. If it fails, report the observed behavior before declaring rebranding complete.
- Run the repo’s pnpm typecheck and pnpm test. Include relevant migration, domain, command, API/BFF and web contract coverage. Plan the work in dependency order: migration/settings, economic transaction and quote, Discord publication and edit recovery, then web presentation and verification.

## References

- [Reviewed repository revision](https://github.com/JoshBaldwin101/CorpBot/tree/71471dfd36a3b7ee4f734ee778f42b3bb654c070)
- [Discord Forum Channels FAQ](https://support.discord.com/hc/en-us/articles/6208479917079-Forum-Channels-FAQ)
- [Discord message attachment edits](https://docs.discord.com/developers/resources/message#edit-message)
