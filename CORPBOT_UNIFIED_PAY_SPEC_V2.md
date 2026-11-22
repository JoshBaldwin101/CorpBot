# CorpBot unified payment spec

This spec supersedes the initial pay spec and the attached implementation plan. Extend Discord’s existing `/pay` command to handle every direct dollar payment within the current Universe.

## Command and rollout

| Option | Requirement | Behavior |
| --- | --- | --- |
| `amount` | Required and listed first | Positive amount using the existing `/pay` validation and money representation. |
| `user` | Optional in Discord | Native Discord user picker for an eligible member wallet. |
| `corporation` | Optional in Discord | Name autocomplete for eligible recipient corporations. |
| `from` | Optional | Name autocomplete for treasuries controlled by the caller. The first choice, "-- My Account --", pays from the caller’s wallet, the same as omitting `from`. |
| `memo` | Optional | Plain text of up to 300 characters, validated with the repo’s existing free-text rules. |

Require exactly one recipient before account lookup or transfer preparation. For neither, reply privately with “Choose a user or a corporation to pay.” For both, reply privately with “Choose either a user or a corporation as the recipient.”

Keep `/pay amount:25 user:@Alex` working. Remove `deposit` and `pay` from the registered `/corporation` subcommands and update command help, usage, README, and SPEC references. If a stale Discord interaction arrives during rollout, reply privately with the equivalent `/pay` usage and move zero funds. Preserve the opening deposit on `/corporation create` and review the existing shared service call sites before modifying them. This change covers Discord direct payments.

## Selection and authority

Reuse the shared corporation name autocomplete in `companies.suggest` and route using the focused option. Scope by Universe and eligibility before limiting results to 25. For `corporation`, offer active corporations that are payable under existing access rules. Corporate membership is unnecessary. For `from`, offer active corporations whose current CEO is the caller. Show names and return stable corporation IDs.

Resolve submitted corporation IDs within the interaction’s Universe and apply the same eligibility rules at execution. Autocomplete is advisory. A typed name, stale ID, inaccessible corporation, or out-of-Universe ID gets a private error prompting the user to select again. An invalid supplied `from` always fails. Omitting `from`, or choosing "-- My Account --", pays from the personal wallet. Preserve the existing member recipient eligibility and bot rejection, and verify the recipient can hold a wallet in this Universe.

| Source | Recipient | Behavior |
| --- | --- | --- |
| Personal wallet | Member | Confirm privately, then pay. |
| Personal wallet | Corporation | Confirm privately, then pay, including payments into your own corporation. |
| CEO-controlled treasury | Member | Confirm privately, then pay. A CEO can pay their own wallet at any ownership percentage. |
| CEO-controlled treasury | Corporation | Confirm privately, then pay a different corporation. |

Reject transfers where the resolved account IDs are identical. Apply the Universe’s existing `transfersEnabled` setting to all four routes, checking it again when a pending payment is confirmed. Direct payments move existing dollars between accounts. Issuance, loans, payroll, and incorporation funding stay outside this flow.

## Payment flow and receipts

**Every payment.** Send the caller a private preview with Confirm and Cancel buttons. For example, “Pay $25.00 from <@payer_id> to <@user_id>?” or “Pay $75.00 from Corp Inc. to <@user_id>?” Name a corporation literally and mention a member with their Discord user id. Opening the preview moves zero funds. Give the confirmation a 10-minute lifetime. Cancel and expiry end the confirmation. An insufficient-funds response can leave the intent open until expiry so the same caller can retry after funding the account.

**Finished receipt.** After Confirm, replace the private prompt with a short acknowledgement and post the receipt in the channel. Mention the paying user and, when the recipient is a member, mention that member too. Those mentions may notify. For example, “<@payer_id> paid <@user_id> $25.00. Your balance is $120.00.” A treasury payment also names the corporation: “<@payer_id> paid <@user_id> $75.00 from Corp Inc.” Person-to-person receipts still show the payer’s resulting balance. On every route, format amounts as dollars with the shared formatter. Include the memo in the preview and the receipt when supplied. Escape memo text and corporation names so Discord formatting is literal. The private preview itself does not notify anyone.

## Ledger and confirmation

Reuse CorpBot’s balanced ledger and existing transaction mechanism. Each successful transfer commits its debit, credit, and payment record together. Persist the amount, both account IDs, authorizing Discord user ID, and optional memo. Keep existing operation types for wallet-to-wallet, wallet-to-treasury, and treasury-to-wallet so existing history and cash breakdowns continue to work. Use a treasury-to-treasury operation type that leaves personal cash breakdowns unaffected.

Persist treasury intents with the Universe, issuer, amount, source and destination IDs and kinds, memo, state, expiry, original slash interaction key, and a reference or snapshot for replaying a successful receipt. Bind buttons to the intent. Validate the initiating user and Universe for both buttons before processing an action or returning details. A duplicate slash delivery reuses the original payment result or intent under the original interaction key. It cannot create a fresh intent after cancellation, expiry, or completion.

On confirm, handle a previously completed intent by returning its recorded result to the original issuer in the original Universe. For a new confirmation, require an open, unexpired intent. Inside the transaction, recheck `transfersEnabled`, resolve both accounts again, recheck account eligibility and the current CEO, verify the accounts differ, and check available funds. Post the balanced transfer under a stable idempotency key for the intent and mark it confirmed in the same transaction. Cancel and Confirm must contend on the same persisted intent state. If Cancel wins, no post occurs. If Confirm wins, Cancel cannot undo it. Failures leave both balances unchanged.

## Implementation and acceptance

Start with the command definitions, interaction dispatch, and handler in `apps/pi/src/bot/`. Reuse the existing company suggestion and ledger code. Follow the existing migration and Discord component interaction patterns for treasury confirmations. Verify autocomplete and command registration through the Discord interaction entry points.

- Exercise all four successful routes. Check balance changes, ledger type and metadata, receipt dollar formatting, and optional memo on each. Include treasury-to-own-wallet with a CEO who is not the sole shareholder.
- Verify every route confirms in private before moving funds, then posts a public receipt. Person-to-person receipts display the resulting balance and mention both users. A corporation recipient is named literally, and a treasury payment also names that treasury. Test a memo containing Discord mention and Markdown syntax.
- Verify both recipient errors, bot rejection, self-payment, stale or out-of-Universe IDs, inaccessible recipients where applicable, and invalid `from` with no wallet fallback. Check balances remain unchanged.
- Verify autocomplete scopes by Universe and eligibility before the result cap. Include an eligible recipient the payer does not belong to and a treasury the payer does not control.
- Verify another user or Universe cannot confirm or cancel. Verify a former CEO, an unavailable account, a disabled transfer setting, insufficient funds, cancel, and expiry cannot debit an account. Include a transfer setting change after opening the preview.
- Replay a personal slash interaction and a treasury slash interaction. Test duplicate confirmations and a Confirm/Cancel race. Verify at most one payment, the correct final intent state, and a stable receipt on replay.
- Verify the registered command list and help direct users to `/pay`, a stale subcommand returns guidance without posting, and incorporation still collects its opening deposit.
