# CorpBot — Private Share Trading and CEO Succession

**Product requirements and behavioral specification**  
**Prepared for:** Grok Build (planning agent)  
**Decision baseline:** December 13, 2026  
**Status:** Product design consolidated; implementation plan not yet prepared  
**Scope:** Private secondary share transfers, separation of ownership and executive authority, shareholder elections, CEO offers, voluntary resignation, vacancies, and their integration with existing CorpBot systems.

---

## 0. Assignment for Grok Build

Read this specification in its entirety, then inspect the current CorpBot checkout and prepare a comprehensive implementation plan. Do not begin implementing features merely because this document describes them. Determine how the requirements map onto the actual repository, migrations, existing domain services, ledger, notifications, API contracts, authorization, Discord interactions, web routes, UI, and tests.

This document is a consolidation of product decisions made with Josh. Its purpose is to communicate the intended behavior, invariants, rationale, and interactions between features, not prescribe a particular database schema or code architecture. Where implementation choices are delegated, choose the simplest robust approach consistent with the existing project. Do not expand product scope to solve hypothetical future problems. If a material product decision is genuinely missing, surface it explicitly rather than silently changing an approved rule.

### 0.1 How to interpret this document

- **Required:** A confirmed product decision, existing baseline requirement, or necessary consequence of a confirmed decision. Treat these as acceptance criteria.
- **Planning default:** A recommendation or detail not separately approved by Josh. Use it as a proposed implementation assumption; flag it in the plan if it changes user-visible behavior or needs approval. A small number of these defaults are deliberately called out rather than misrepresented as prior decisions.
- **Deferred:** Explicitly outside this release. Preserve reasonable extension points, but do not implement the deferred feature.

The most recent decisions supersede earlier brainstorming. In particular, there is no longer a vacancy-specific plurality or reduced voting threshold; there is no mandatory pre-nomination consent, nomination notification, or interim CEO; an election winner is **offered** the CEO position rather than automatically appointed. Earlier proposals that conflict with these rules are not requirements.

### 0.2 Required planning output

Produce an implementation plan that identifies:

1. The current implementation baseline and gaps, with actual repository files and symbols, including assumptions in legacy code that a CEO owns shares, a founder remains CEO, or every active corporation has a CEO.
2. Dependencies and an ordered set of implementation milestones, including database migrations, compatibility, and a safe rollout strategy.
3. Domain state transitions, transaction boundaries, concurrency guarantees, idempotency, authorization, validation, and failure recovery.
4. API, web, and Discord changes, including reuse of the existing notification system and minimum slash-command footprint.
5. The complete tests necessary to prove the requirements, with negative and concurrency cases, not just happy paths.
6. Explicitly identified conflicts with current code and any unresolved product questions, including the planning defaults in section 15. Do not unnecessarily defer routine engineering decisions to Josh.

Do not interpret example field names, tables, or suggested state labels below as a mandatory implementation schema. Reuse existing abstractions where appropriate. The current checkout is authoritative for engineering details; this specification is authoritative for the new product behavior.

## 1. Context and product objectives

CorpBot is a Discord-based fictional economy and corporate simulation, with a web portal for richer management functionality. Corporations have a recognizable public identity, membership, a treasury, payroll, share ownership, and a CEO. The project is moving beyond founder-controlled corporations toward genuine transferable ownership and shareholder governance.

These features must work as one system. Private share trading enables ownership to change independently of employment or executive authority. Share ownership gives voting power. Voting can authorize a CEO offer. The successful recipient must choose to take office. Succession changes control of an existing corporation without destroying that corporation's identity, treasury, employment relationships, ownership register, or transaction history.

### 1.1 Design principles

- **Ownership, employment, and executive authority are distinct.** Buying, selling, gifting, or losing shares is never by itself an appointment or removal of a CEO.
- **Takeovers require genuine majority backing.** Inactivity should never enable a minority takeover. A hostile takeover should reflect real ownership power and coalition building rather than a moment of inattentiveness by the incumbent CEO.
- **Minimize procedural friction.** No nomination period, mandatory waiting period, separate no-confidence vote, unnecessary confirmation round, or redundant appointment pathway. An election and acceptance can complete in seconds when the necessary support and willingness already exist.
- **Never force executive responsibility onto another person.** Election results authorize an offer, not an automatic transfer of CEO permissions.
- **Never freeze a market to hold an election.** Even during an election or pending CEO offer, shares must be transferable. A shareholder must not gain a market-halting tool merely by meeting the election initiation threshold.
- **Vacancies are undesirable but preferable to unapproved control.** A corporation without a CEO actively seeks a replacement. Automated corporate operations continue. Nobody gets unrestricted executive authority simply by being the largest shareholder.
- **Keep Discord commands minimal.** Governance lives on the website, with Discord used for notifications and interactive offer resolution. Reuse existing functionality rather than adding overlapping commands.
- **Design for future public trading, not implement it.** Separate governance from market listing status and disclosure policy; preserve compatibility with more frequent ownership changes.
- **Prioritize security and transactional correctness.** Currency, shares, elections, executive permissions, and notifications are interdependent, authoritative server-side state. A stale browser or Discord message must never grant a second transaction or executive appointment.

### 1.2 Current project baseline (verify in checkout)

The project has a Pi-hosted Fastify API and Discord bot, SQLite (WAL), a Netlify-hosted web SPA and authenticated API gateway, and Discord OAuth. The Pi's domain/database layer is the authority for economic state. Existing work includes corporate profiles, treasury and payments, payroll, employment offers, member management, and a persistent notification system spanning Discord DMs and the website. Do not build separate implementations for web and bot.

Relevant existing specifications include `SPEC.md` and `CORPBOT_INCORPORATION_SPEC.md`. The latter updates the founding share quantity from the older baseline of 100 to 1,000 for newly created corporations; it requires preservation of existing issued totals and holdings. Verify the actual production schema and historical migrations before planning. Existing naming such as `companies` in code is an implementation detail; use **corporation** in user-facing text. Preserve stable corporation IDs, public profiles, and Discord forum threads through changes of leadership.

The existing notification system is particularly relevant: interactive and informational notifications, durable delivery/reconciliation, DM and web representations of the same interaction, outcome notifications to the actual original sender where applicable, deduplication, and persistent expiry/resolution. Job offers are a useful model, not a reason to couple unrelated offer types together.

### 1.3 Scope boundary

This release includes private share offers and transfers, shareholder/CEO independence, elections, CEO offers, immediate resignation, automatic vacancy succession, the resulting permissions and membership changes, notifications, and essential website UI. Integrate with existing corporation creation, closure, profile, payroll, work, payment, employment, notifications and server boundaries insofar as they are affected.

Do not add public listings or a stock exchange, IPOs, new share issuance, share splits, buybacks, dividends, market pricing, buyer-initiated offers, fees, a board of directors, additional executive roles, multiple classes of shares, inactivity votes, interim CEOs, emergency administrator appointments, or configurable governance controls in this release. See section 14 for future compatibility requirements.

## 2. Core definitions and authority model

| Concept | Meaning |
| --- | --- |
| Corporation | One guild-scoped entity with stable identity, treasury, share register and membership. Public visibility of its profile is separate from whether its shares are publicly traded. |
| Founder | Historical incorporation identity. Founding does not confer permanent executive authority. |
| CEO | Current holder of executive authority, represented independently of share ownership. May be absent during a vacancy. |
| Employee / member | A person with an active corporate employment/membership relationship. May or may not hold shares. |
| Shareholder | An owner of at least one issued share in the corporation. Need not be employed or hold executive office. |
| Outstanding shares (S) | All issued and outstanding whole common shares of the corporation, as recorded in authoritative state. Not merely shares held by active or participating users. |
| Vote | A shareholder's explicit commitment of voting power to a single candidate under the recommended ballot representation. Weight is constrained by current holdings. |
| Succession process | A logical process to select a CEO. May be an ordinary time-limited election with a sitting CEO or a continuous vacancy process. |
| Voting round | A period in which votes can be cast or changed; ends upon a qualifying winner or the ordinary election deadline. A vacancy process can resume voting after an unsuccessful offer. |
| CEO offer | A time-limited, interactive invitation authorized by a completed winning vote. It is not a transfer of office until accepted. |
| Vacancy | A corporation has no serving CEO; executive authority is unavailable to ordinary users. |
| Listing status | Private or, in a future release, publicly traded. Does not dictate who holds executive authority. |

### 2.1 Independence of roles (required)

A user can be a CEO with zero shares, a shareholder with no membership, a member with zero shares, or a user holding shares in corporations where they do not work. Existing many-to-many employment remains intact. A CEO may retain employment in other corporations. Receiving shares does not create a job, and accepting employment does not issue shares. Leaving employment does not surrender ownership. Removal from employment, wage changes, and governance must not implicitly change holdings.

The founder begins with all founding shares and initially serves as CEO under existing incorporation rules. After formation, ownership and office must be decoupled. A founder may sell or gift every share and remain CEO, and a non-founder holding all shares does not become CEO until the required voting and offer process succeeds. The largest shareholder is not a de facto CEO.

All existing CEO authorization checks must depend on the current authoritative CEO identity, not founder identity, ownership percentage, membership role cached in a client, or the fact that someone issued a previous offer. A null CEO must be handled deliberately rather than falling back to a founder, largest shareholder, former CEO, guild administrator, or a service account that can act for them. Existing independent guild administrator powers are not a grant of corporate executive authority.

### 2.2 Share and currency invariants

- Use positive whole integer share quantities; no fractional shares, floating-point ownership arithmetic, or fractional votes. Ownership percentages are derived display values, not authoritative state.
- New corporations use the existing approved founding-share quantity (1,000 in the incorporation specification). Do not normalize existing corporations to 1,000 or assume all corporations have the same issued count. Preserve existing issuance, holdings, and historical records.
- For every active corporation in this release, the total of all outstanding holdings must equal its issued outstanding share count. Balances/holdings cannot become negative. A transfer changes the allocation, not the total issued count.
- Use exact integer comparisons and the existing safe-integer/ledger conventions. A 10% initiation threshold is `10 × shareholder_shares >= S`; a winning majority is `2 × valid_candidate_votes > S`. Implement with overflow-safe arithmetic or equivalent integer division, not rounded percentages. Minimum winning weight is floor(S / 2) + 1. Minimum initiation weight is ceil(S / 10).
- All shares, offers, elections, notifications, actors, wallets, and treasury accounts must be scoped to the same guild and, where applicable, the same corporation. A Discord user ID is global identity, not a global wallet. Preserve snowflake strings and current guild authorization rules.
- Share transactions are purely fictional in-game asset transactions. Do not introduce real-money handling.

Examples: for S = 1,000, initiation needs 100 shares and victory needs 501. For S = 100, initiation needs 10 and victory needs 51. For S = 101, initiation needs 11 and victory needs 51. A displayed 50.0% that is actually less than or equal to one half is not a win.

## 3. Private secondary share trading

### 3.1 Approved trading model

A private share trade is a bilateral, seller-initiated offer to transfer an exact number of already-existing shares in one corporation to a particular user for a specified total price. It is not a sale of new shares by the corporation, an investment round, or a public market order.

Required rules:

- Only the current owner of shares can offer their own shares. Executive authority alone does not authorize selling anyone else's holdings.
- Seller-initiated offers only. No buy offers, bid/ask order book, public listings, or automatic matching.
- Whole shares only; quantity is an integer greater than zero.
- A zero total price is allowed and means a gift. Negative prices are invalid. Use existing whole-unit currency and safe-integer conventions.
- Offers specify a **total** price for the quantity, not a mandatory per-share price. If a per-share equivalent is shown, it is derived and may be fractional for display only.
- No reservation or escrow of shares while an offer is pending. Seller retains ownership, economic rights and voting power until the transaction actually commits. Multiple pending offers cannot result in selling the same shares twice.
- No share issuance, dilution, fees, or new currency. A paid secondary sale moves existing currency from the buyer's wallet to the seller's wallet. Corporate treasury is unaffected.
- Offers can be rescinded by the seller while pending. Recipient can accept or decline. No implicit purchase by receiving an offer.
- Share transfers do not change the CEO, create or terminate employment, alter wages, or change existing CEO offer outcomes.

**Planning defaults:** Direct user-to-user transfers within the same guild, with both parties subject to the existing active guild eligibility rules. Corporate entities owning other corporations' shares are deferred, though schema choices should not gratuitously prevent future extension. A seven-day private share offer expiry was proposed in the earlier discussion (consistent with job offers), but not separately confirmed; use it as the planning default and flag it. It is distinct from the approved 24-hour CEO offer expiry. Website-first offer creation/management and no new slash commands for share trading are recommended defaults in light of Josh's later explicit command-minimization preference; earlier suggestions for `/corporation offer-shares` and `/corporation shareholders` were not approved requirements. Reuse the notification acceptance surface on web and Discord.

### 3.2 Offer creation and review

The offer must unambiguously identify the corporation, seller, intended recipient, whole share quantity, total price (guild currency), creation time, expiry, and status. Bind the action to the seller's authenticated identity and guild. Validate the seller currently holds at least the requested quantity when creating it, that the target is an eligible user in the same guild, and that the corporation can trade under existing lifecycle rules. Do not treat the displayed quantity or price from the client as authoritative at acceptance; use the stored terms.

Planning defaults: reject self-transfers (they do not change ownership); do not require current buyer funds at creation (the buyer may acquire funds before accepting). Do not add arbitrary duplicate-offer policies or limits beyond existing rate limiting unless the plan identifies an actual need. Outstanding offers may overlap in quantity because they are non-reserving; make that fact clear when reviewing outstanding offers.

Offer notifications are interactive and private to the intended recipient, using existing notification review patterns. The recipient must see the exact terms before accepting, including whether it is a gift. Sellers can review pending outbound offers and rescind them without needing to locate an old Discord message. The precise location of the share-offer controls is delegated to the agent; use the existing corporation Shares and Notifications UI where practical.

### 3.3 Offer state machine and resolution

Conceptual states: `pending`, `accepted`, `declined`, `rescinded`, `expired`. These terminal outcomes are mutually exclusive. Use existing lifecycle conventions rather than necessarily adopting these literal enum names.

| Action | Preconditions | Result |
| --- | --- | --- |
| Create | Valid corporation, seller, target and terms; sufficient current seller holdings | Pending offer; notification intent persisted; no asset movement |
| Accept | Authenticated recipient; pending, not expired; current seller holdings sufficient; buyer can pay; valid corporation and participants | Atomic transfer and accepted outcome |
| Decline | Authenticated recipient; pending and not expired | Declined; no asset movement |
| Rescind | Authenticated original seller; pending and not expired | Rescinded; no asset movement |
| Expire | Pending and deadline reached | Expired; no asset movement |
| Replay / stale interaction | Offer already resolved or action repeated | Return existing outcome or a clear stale-state response; never repeat effects |

The recommended behavior for a temporary acceptance failure, such as insufficient funds or seller holdings, is to reject the attempt atomically and leave the offer pending until its deadline or another resolution action. The original terms must remain unchanged. If the underlying corporation is permanently ineligible (e.g., closed), apply existing closure policy and terminally invalidate the offer as appropriate; do not permit settlement against a closed corporation. The exact status names and whether a failure is retryable should be specified in the agent's plan.

### 3.4 Settlement transaction

At acceptance, within one authoritative transaction:

1. Resolve/replay an already-committed logical request when appropriate, then validate the actor, guild, offer status, stored terms, expiry and corporation lifecycle state.
2. Re-read seller holdings and buyer funds. Check sufficient shares, safe amounts, and enough money for a positive total price. Check recipient eligibility under the agreed user/guild model.
3. Debit the seller's holding by the exact share quantity and credit the buyer's holding by the same quantity. Maintain the outstanding-share invariant and handle zero holdings consistently.
4. For a paid trade, debit the buyer's wallet and credit the seller's wallet using the existing balanced ledger and history conventions. For a gift, do not emit artificial monetary transfers or zero-value ledger entries. Neither path changes treasury cash.
5. Reconcile any active voting commitments affected by the holding changes (section 6). Do not invalidate a completed election or assign CEO authority because of the transfer.
6. Record acceptance, share movement, price and participants, audit/receipt information and durable notification outcomes. All changes commit together or none commit.

If two recipients attempt to accept overlapping offers, serialized/atomic validation must prevent overselling. If a rescind races with accept, only one terminal transition wins. If a payment races with acceptance, insufficient funds must produce a clean failure, not a negative wallet or partial share movement. This applies equally to Discord and website interactions.

### 3.5 Worked examples

Assume a corporation has 1,000 outstanding shares. Alice holds 600, Bob holds 400, and Bob is CEO. Alice sells 200 shares to Carol for 500 units of guild currency. After acceptance: Alice has 400, Bob 400, Carol 200, Bob remains CEO, Carol's wallet decreases by 500, Alice's increases by 500, the treasury is unchanged, and total outstanding shares remain 1,000.

If Alice instead offers all 600 shares to Carol at zero price, the result upon acceptance is a gift. Alice ceases to be a shareholder and loses the associated voting privileges. Bob remains CEO. If Alice herself had been CEO, she would remain CEO despite holding zero shares.

If Alice owns 100 shares and sends two pending offers of 80 shares each, neither reserves shares. After the first settles, Alice holds 20; the second cannot settle unless Alice subsequently acquires enough shares before its expiry.

## 4. Succession: central rules and initiation

### 4.1 Universal winning rule (required)

Every succession election, whether the corporation has a CEO or is vacant, requires a candidate to receive votes representing **strictly more than 50% of all outstanding shares**. Non-voting, absent, inactive, or abstaining shares remain in the denominator. There is no quorum shortcut, plurality fallback, diminished threshold, or special vote of inactivity. A vote supported by 49% of all shares cannot win simply because nobody else voted.

A candidate need not own any shares themselves; the requirement concerns the voting support they receive. Shareholders owning a majority may decide the election independently if they explicitly cast their votes. This is intentional. Do not create a separate direct-appointment feature just for majority owners, and do not prohibit elections merely because a majority shareholder exists. If a 60% owner is inactive, the remaining 40% cannot remove a CEO or fill a vacancy without their support or changes in ownership. This is an accepted limitation.

### 4.2 Ordinary succession with a serving CEO

A shareholder may initiate an involuntary succession election if they hold at least 10% of outstanding shares **at the time of initiation**. The threshold is an initiation requirement, not a voting threshold; every shareholder, even a one-share owner, can participate once an election is active. Individual shareholder holdings, not combined informal pledges, determine eligibility. No collective initiation mechanism in this release.

An ordinary election begins immediately, lasts up to 48 hours, and closes as soon as an eligible candidate achieves the winning threshold. No mandatory minimum length. One active succession process per corporation. Once started validly, a later sale that reduces the initiator below 10% does not cancel the election; the threshold was satisfied at initiation (derived rule). The initiator has no exclusive ability to manage or cancel other shareholders' votes.

The sitting CEO remains in office with full normal authority while voting and while a CEO offer is pending. An election is a direct vote on candidates, not a separate no-confidence referendum. The incumbent is automatically an eligible choice in involuntary succession. As an implementation default, selecting the incumbent with an absolute majority should resolve the election successfully as retention, without issuing an offer to the person already in office; do not transfer or reset their wage. Flag this explicit edge-case interpretation in the plan.

If the deadline arrives without a qualifying candidate, the election ends without a leadership change. The incumbent remains CEO. Ordinary succession is subject to the cooldown and pending-offer restrictions described in section 8. Do not support a cancellation mechanism by the incumbent or initiating shareholder that could defeat a valid challenge unless a later approved rule explicitly calls for one.

### 4.3 Voluntary departure and automatic vacancy succession

The CEO can resign immediately, including during an active election, cooldown or pending CEO offer. Resignation must not require shareholders to approve the departure or a successor to accept first. It removes executive authority and resets the former CEO's wage to zero as specified in section 9.

A vacancy automatically enters succession immediately and continuously until an eligible winning candidate accepts a CEO offer. There is no separate shareholder trigger, 10% requirement, waiting period, 48-hour expiration, or ordinary cooldown blocking initial or resumed vacancy voting. The same absolute majority requirement continues to apply throughout. A vacant corporation is not a different corporation type and is not automatically dissolved.

Earlier discussions contemplated voluntary elections while the CEO stays in office, plurality fallback, and interim authority. The final approved design is immediate resignation with continuous vacancy succession. Do not invent a separate elective voluntary transition or pre-resignation nomination step. A CEO who also owns shares can participate in elections in the same capacity as any other shareholder. A CEO can therefore choose to retain office and support a regular shareholder-initiated election when eligible, or resign immediately.

### 4.4 Eligibility and candidate discovery

- Every shareholder with positive holdings and existing guild authorization may cast a vote. Employment or CEO status is irrelevant to shareholder voting rights.
- Any eligible non-bot member of the same Discord guild can be a candidate; no shareholding, employment, tenure or activity-score requirement.
- Self-voting is permitted. A candidate need not have opted in beforehand. There is no separate candidate nomination approval phase.
- Incumbent is included in an involuntary election (and can be voted for); there is no incumbent in a vacancy. No automatic nomination of a resigned CEO. A former CEO who is otherwise eligible may be a write-in candidate, subject to the exclusion rules for unsuccessful offers.
- Use existing Discord identity/search capabilities to select eligible candidates on the web; determine actual feasible lookup strategy and guild membership verification from the current checkout. Do not rely on a global user search that leaks unrelated users or permits cross-guild nominations.
- Revalidate eligibility when relevant server-side actions commit, not merely when a list was rendered. In particular, the person offered the position must still be an eligible guild member at acceptance.

## 5. Ballots, write-in nominations and live election behavior

### 5.1 Write-in voting (required)

Nominations are not a separate workflow. Casting a vote for an eligible user who does not yet appear as a candidate immediately adds that user to the ballot and records the vote in the same action. A shareholder can do this at any time during active voting. There is no nomination deadline, pre-election candidate selection period, invitation to become a candidate, or candidate consent requirement before voting.

Candidates receive **no notification merely for being nominated**, receiving votes, gaining or losing a lead, or being removed from the list. A candidate is contacted when the shareholders have formally elected them and an actual CEO offer has been created. This avoids distracting unrelated users with frequent nomination/retraction notifications. An offer is the consent mechanism. No separate candidate-withdrawal workflow is required before an offer.

Shareholders may change their votes during active voting, including changing to a new write-in candidate. Voting is closed during a pending CEO offer and after an ordinary election concludes. Once the threshold has been achieved and the result committed, a voter cannot change that outcome by changing a ballot, selling shares, or voting elsewhere. A new succession process is necessary to change control again after resolution and the required cooldown, except for the continuous vacancy rules below.

### 5.2 Ballot representation

**Planning default:** One candidate per shareholder at any given time, with a vote action committing all currently held shares to that candidate. Do not add split voting, per-share ballot allocation, ranked-choice voting, proxies, delegation, or a separate abstention candidate. The previous conversation did not explicitly finalize split voting. This default is consistent with the agreed example in which a shareholder updates a vote to exercise all newly acquired shares.

Allow a shareholder to clear an existing ballot while voting is active (planning default). That removes their committed votes and returns those shares to the unvoted total. Whether someone has never voted or has withdrawn a vote, uncommitted shares still count toward all outstanding shares. A separate affirmative abstention action is not required for the winning calculation; avoid presenting abstention as a candidate capable of winning.

A vote action must:

1. Validate guild and corporation scope, active voting state and deadline, current share ownership, candidate eligibility and candidate exclusion status.
2. Atomically replace the caller's previous ballot (if any) with a commitment equal to the caller's current eligible holdings, for the selected candidate.
3. Create the candidate entry if needed. Recalculate authoritative totals, verify that no candidate can receive more than actual committed voting power, and evaluate the strict majority threshold.
4. If a candidate qualifies, close the round and create exactly one winning result and CEO offer in the same authoritative transaction (or resolve incumbent retention without an offer under the proposed interpretation). Otherwise, persist the ballot and leave voting active.

A repeat of the same action with unchanged holdings should not accumulate votes. Changing a vote moves the weight rather than duplicating it. An explicit update to the same candidate after acquiring shares increases the committed weight to current holdings; a stale replay of an earlier action must not be treated as a fresh authorization to cast additional shares.

### 5.3 What counts as a majority

The total committed voting power of all candidates may be less than the outstanding share count. The number of people voting, voter turnout as a percentage of participants, and simple candidate ranking do not determine victory. Compute the candidate's support against all outstanding shares. A candidate at exactly 50% is not elected. More than one candidate cannot simultaneously hold a strict majority if voting invariants are maintained.

For example, in a corporation with 1,000 shares:

| Candidate A | Candidate B | Unvoted shares | Result |
| ---: | ---: | ---: | --- |
| 500 | 0 | 500 | No winner; 50% is insufficient |
| 501 | 0 | 499 | A qualifies immediately |
| 300 | 100 | 600 | No winner even though A has 75% of votes cast |
| 490 | 510 | 0 | B qualifies immediately |
| 200 | 200 | 600 | No winner |

The last two rows illustrate valid aggregate possibilities, not a promise that voting can continue after a winning threshold has been reached. In an ordinary election, a no-winner condition lasts until the deadline; in a vacancy, voting remains open indefinitely until a candidate qualifies.

### 5.4 Candidate eligibility changes

Eligibility must not depend on an outdated candidate picker. At minimum, reject attempts to vote for an ineligible user and reject acceptance of an offer by a user who is no longer eligible. The agent should identify existing guild-member lifecycle events and design a safe policy for candidate departure during voting, consistent with the existing guild authorization model. Recommended default: invalidate votes for an unavailable candidate, notify affected shareholders only as appropriate, and allow them to select another candidate; do not let an ineligible candidate close voting successfully. Do not confiscate shares or change the majority denominator merely because a user is absent. See section 15 for this unresolved lifecycle detail.

## 6. Share transfers and dynamic voting power

### 6.1 Required behavior

Share ownership and voting commitments are separate pieces of state. Holding shares confers the ability to vote; a particular vote commits some or all of that ability. Transfers are allowed during any succession state, including ordinary voting, continuous vacancy voting, pending CEO offers, and cooldowns.

**Selling or gifting shares reduces recorded voting power as necessary to keep it within the seller's current holdings. Buying or receiving shares increases potential voting power but never automatically votes the newly acquired shares.** This is a deliberately asymmetric rule. It prevents a seller from retaining votes they no longer own, while also preventing a transfer alone from electing a new CEO or creating a CEO offer.

For a shareholder with a stored commitment of V shares and current holding H after a transfer, the new commitment for an active or resumable ballot is at most `min(V, H)`. A holding of zero means zero committed voting power and no further shareholder ballot privileges until the user acquires shares again. A new or larger holding does not restore old lost votes and does not increase a stored commitment. Only a fresh explicit voting action can increase that commitment, subject to section 5.

In an ordinary or vacancy voting round, all recorded weights must stay within current ownership. The sum of all committed voting power must be at most S. Use this rule in all code paths that mutate holdings, not only one website endpoint. Gifts and paid sales behave identically with respect to voting power.

### 6.2 Worked example: no implicit election

A corporation has 100 shares. A holds 45 shares and has cast all 45 votes for candidate X. B holds 55 shares and has not voted. B sells 10 shares to A.

| State | A holding | A votes for X | B holding | B votes |
| --- | ---: | ---: | ---: | ---: |
| Before transfer | 45 | 45 | 55 | 0 |
| After transfer | 55 | 45 | 45 | 0 |
| After A explicitly updates their vote | 55 | 55 | 45 | 0 |

After the transfer, candidate X has 45% support, not 55%. No CEO offer exists merely as a consequence of trading. A then explicitly updates the vote and candidate X qualifies at 55%. The election concludes and an offer is issued. Only acceptance transfers office.

### 6.3 Worked example: seller loses votes, buyer gains potential

A holds 40 shares and has committed all 40 to X. B holds 60 and has committed 20 to Y due to earlier purchases. A transfers 15 shares to B. A now holds 25, and X's support from A drops to 25. B now holds 75 but Y's support from B remains 20. Neither the transferred shares nor their old votes travel to the recipient. A later reacquisition does not revive the 15 removed votes. B may explicitly cast or update a vote to exercise the newly available voting power.

The same cap logic applies when a seller already has uncommitted holdings: if A holds 60 with only 40 committed and sells 10, the commitment stays 40 because it is still fully backed. Selling another 15 drops A's holdings to 35 and caps the commitment to 35.

### 6.4 Pending offer boundary: frozen result, mutable future eligibility

When a candidate achieves an absolute majority and the voting round closes, the completed result becomes binding. Later share trades must **not** invalidate or retroactively alter that result, and must not revoke an outstanding CEO offer merely because ownership changes. Otherwise a shareholder could sabotage an appointment after formal approval or a completed result could constantly reopen with the market.

Distinguish between:

- **Immutable closed-round evidence:** candidate, support weight, outstanding share denominator, timestamp, and ballot evidence at the winning transition. This establishes why the offer was issued. Preserve the historical result even if holdings change afterward.
- **Live or resumable commitments:** only relevant if a vacancy needs to resume voting after a failed offer. These may never exceed current holdings. Cap commitments as holdings are reduced during an offer pause (or otherwise preserve equivalent information so later re-acquisition cannot restore voting power that was lost). A new purchase still does not automatically vote. Do not mutate the recorded winning snapshot to accomplish this.

For ordinary succession, a failed offer ends the process; no live ballots need to be resumed. For vacancy succession, if the candidate declines, expires, or is no longer eligible, preserve other still-valid commitments, clear votes for the unsuccessful candidate, and resume immediately. Make sure reconciliation occurs even if someone sold all shares and reacquired shares while voting was paused. This is an implementation consequence of the approved dynamic-voting and ballot-preservation rules, not an additional market restriction.

Example: A and B jointly elect X with 55 of 100 shares. During the offer period A sells enough shares that A+B now own only 40. X's offer remains valid and X can accept based on the completed result. If X declines during a vacancy, their votes are cleared, other candidates' remaining votes remain bounded by present holdings, and the resumed election must satisfy the current strict majority rule. X's historical 55-vote result is not rewritten.

### 6.5 Concurrency and integrity

The share transfer transaction and every vote/majority-resolution transaction must use an equivalent serialization mechanism for the same corporation. In SQLite, use the project's existing immediate transaction/ledger patterns where appropriate; do not commit half a share transfer and reconcile votes asynchronously. Determine actual locking and transaction composition from the checkout.

If a vote and a transfer race, the outcome must be equivalent to a valid serial order:

- If the vote commits first with a strict majority, the result is binding and the subsequent trade cannot undo it.
- If the transfer commits first, the vote uses current holdings and may no longer achieve a majority.

The same guarantees apply when two shareholders vote concurrently, change votes, or retry from both platforms. A single winning result must be created, no duplicate offers may exist, and no historical or live tally may count the same shares twice. If an ordinary election deadline has passed, an overdue worker must not allow another vote simply because it has not marked the election as expired yet.

## 7. CEO offers and acceptance

### 7.1 The offer is the result of a winning election

Once an eligible new candidate reaches over 50% of outstanding shares, the voting round ends immediately and a CEO offer is issued to that candidate. The notification should communicate that the shareholders of the named corporation voted to offer them the CEO position, not that they already hold it. No appointment, membership change, wage change or authority transfer occurs when the offer is created.

All new CEO appointments, including a candidate who voted for themselves and a candidate selected by a majority shareholder, require explicit acceptance. A person cannot be saddled with control through another user's vote. A majority owner can initiate, vote and have a willing candidate accept in seconds; there is no artificial waiting period. Do not implement implicit consent based on self-voting, prior employment, nomination, the number of shares held, or a prior unrelated job offer.

The recipient can accept or decline in the website or through the existing interactive Discord notification system. There is a single canonical offer state, not independent votes or decisions in each interface. A Discord DM is a delivery mechanism, not the authority to decide whether the offer remains valid. The offer remains available on the site even when DMs cannot be delivered.

### 7.2 Offer terms and validity

Each offer binds the corporation, guild, exact recipient, originating succession process/round and completed result, creation timestamp, expiry timestamp, and status. Store enough evidence to verify the election that authorized the offer and to display/audit the outcome later. The offer expires after **24 hours** by default, measured from the time it is issued, not from the time the recipient first sees a notification.

Use persisted UTC timestamps and an authoritative server clock. A notification delivery delay does not extend the offer. At the expiry boundary the offer is no longer acceptable; late acceptance must not succeed even if a scheduled expiry job has not yet run. No new voting may occur while a CEO offer is pending, including in a vacancy. A single corporation must never have multiple outstanding CEO offers.

No subsequent share trade can invalidate a completed election's offer. No candidate consent or repeated shareholder confirmation is required after victory; only the recipient's acceptance is needed. The incumbent cannot rescind an election-authorized CEO offer as though it were their personal job offer. A regular shareholder cannot withdraw or override it. Resignation of the incumbent does not cancel it.

### 7.3 Acceptance transaction

Validate and commit a CEO acceptance atomically:

1. Authenticate the intended recipient and enforce the exact guild/corporation binding. Resolve already-completed replay requests safely; reject any non-recipient or tampered/stale interaction.
2. Verify that the offer remains pending and unexpired, belongs to the corporation's current succession process, is the only pending CEO offer, and that the corporation and candidate remain eligible. Do not re-tally the winning vote against post-election holdings. Do not require the recipient to hold shares.
3. Determine the current CEO from authoritative state at the moment of acceptance, which may be the original incumbent or null if they resigned while the offer was pending. Do not treat the CEO at election initiation as an unchangeable current authority.
4. If there is an outgoing CEO, remove their executive authority, convert them to an ordinary member, and reset their wage to zero. If the outgoing CEO already resigned, do not apply an additional demotion or wage change. If the recipient already is the current CEO due to a previously completed replay, return the recorded outcome rather than reapplying transitions.
5. Ensure the recipient has an active membership relationship, restoring/reusing existing membership according to domain conventions if necessary. Preserve an existing active employee's wage and shares; for an external or inactive former member joining as CEO, use a zero wage. Set the current CEO and corresponding authority consistently. Other employment and ownership remain untouched.
6. Resolve the offer as accepted, close the succession process successfully, record before/after CEO identity and relevant audit/history data, persist outcome notification intents and required projection refreshes. Commit together.

The new CEO's permissions take effect when the authoritative transaction commits, not when a Discord post or web cache updates. The previous CEO's permissions end at that same commit (or earlier on resignation). Acceptance cannot be used to create two CEOs, duplicate membership, apply a second wage reset, or move any shares or cash.

### 7.4 Declined or expired offers (required)

The unsuccessful candidate becomes ineligible for further offers and voting selection **for the remainder of that succession process**. The exclusion is corporation/process-specific, not a guild-wide permanent blacklist and not a restriction on holding shares, selling shares or voting for someone else. A subsequent ordinary succession process may nominate them again. The approved design does not include a separate opt-back-in workflow for an excluded candidate; see the limitation in section 15.

When an offer is declined, expires, or cannot be accepted because the candidate is permanently ineligible under the current lifecycle rules:

- If a CEO remains in office, the succession process ends unsuccessfully; no wage, membership or authority changes occur, and the ordinary cooldown applies.
- If the corporation has no CEO, vacancy succession immediately resumes voting as the same logical process. Clear all current/resumable commitments for the unsuccessful candidate, preserve other valid commitments, and reconcile ownership and eligibility. The candidate cannot be selected again in that same process. Shareholders whose votes were cleared may cast new votes.
- Preserve the completed-round record and the unsuccessful offer's history. Do not delete evidence that a candidate previously reached a majority.
- Resolve and synchronize notification states. The failed candidate receives no duplicate new offer from this same vacancy unless a later product rule explicitly permits it.

For permanent candidate invalidity, the exact terminal status should be chosen consistently with current offer conventions (e.g. invalidated versus declined/expired), but the state transition must not leave the company permanently blocked by a pending offer. Temporary inability to verify a Discord membership due to a service outage should fail closed and not be mistaken for definitive departure; allow retry until expiry or confirmed invalidity.

## 8. Succession state machine, durations and invariants

### 8.1 Timing settings

| Parameter | Current fixed default | Meaning |
| --- | --- | --- |
| Shareholder initiation threshold | 10% of outstanding shares | Minimum ownership to begin ordinary involuntary succession |
| Winning threshold | Strictly over 50% of outstanding shares | Universal rule for both occupied and vacant CEO positions |
| Ordinary voting duration | 48 hours | Maximum duration for an ordinary election with a CEO in office |
| CEO offer validity | 24 hours | Time from issuance for the elected candidate to accept or decline |
| Ordinary succession cooldown | 24 hours | Starts at voting conclusion, not offer acceptance or offer expiry |
| Vacancy voting duration | Indefinite | Continues until succession succeeds, with pauses for pending offers |

These are product defaults, not new user-configurable UI settings for this release. The offer validity and cooldown are distinct policy durations; their **enforcement** is linked. Future configuration might be guild-admin, CEO, founder or other governance-controlled; no decision on configuration authority has been made. Do not give the CEO unilateral authority to change these rules now.

### 8.2 Critical rule: ordinary election gating

> **A new succession election cannot begin until the cooldown has elapsed AND the CEO offer has been resolved.**

This exact rule is especially important to Josh. It must be a server-side invariant, not merely a disabled frontend button. An active election also prevents another election from starting. A pending offer and active voting cannot coexist in any situation.

For ordinary elections, calculate the earliest permitted next start as the later of the cooldown end and actual offer resolution time, if there is an offer. If there is no pending offer and the cooldown has elapsed, a shareholder who meets the initiation requirement may begin a new election. If the offer is accepted or declined early, the remaining cooldown still applies. If the offer outlasts the cooldown, the unresolved offer blocks initiation until it resolves. The cooldown begins when voting ends, whether the election produces an offer, reaches an ordinary deadline with no winner, or retains the incumbent under the proposed default.

| Hypothetical cooldown | Hypothetical offer expiry | Offer resolved after | Earliest ordinary start after voting ends |
| --- | --- | --- | --- |
| 24h | 24h | 1h | 24h |
| 24h | 24h | 24h (expiry) | 24h |
| 48h | 72h | 60h | 60h |
| 48h | 72h | 72h (expiry) | 72h |
| 72h | 24h | 5h | 72h |

The hypothetical non-default settings illustrate why the AND gate matters; they do not authorize adding settings controls in this release. Do not hardwire the durations to equal one another or enforce a false restriction that an offer must always expire by the cooldown deadline. Prevent actual overlap regardless of their values.

### 8.3 Vacancy exception, not a loophole

A vacant corporation is already in a continuous succession process. It must start automatically when the vacancy occurs and immediately resume after an unsuccessful offer. The normal cooldown does not block these transitions. This is **not** permission to start multiple new elections or ignore pending CEO offers. It is continuation of the same logical vacancy process until a CEO accepts.

If an incumbent resigns during the ordinary cooldown with no active election/offer, vacancy voting starts immediately, even though an ordinary election would be prohibited. If an incumbent resigns during a pending offer, the offer stays pending and vacancy voting does not begin until that offer is resolved unsuccessfully. If the offer is accepted, the vacancy is filled without another vote.

Recommended implementation interpretation: when vacancy succession finally succeeds, ordinary succession gating uses the timestamp of the final voting round's conclusion and the offer's resolution. That preserves the approved rule that cooldown starts on voting conclusion rather than acceptance. Earlier failed vacancy rounds do not impose a separate post-vacancy cooldown. The agent should make this timestamp choice explicit in the plan.

### 8.4 Conceptual state machine

Treat the corporation's current CEO, the active succession process, the active voting round and the pending offer as separate but consistent facts. The table below describes authoritative transitions, not required schema names.

| Current state | Trigger | Next state and required effects |
| --- | --- | --- |
| Serving CEO; no active process | Eligible shareholder starts election; gating satisfied | Ordinary voting; deadline now + 48h; incumbent retains authority |
| Serving CEO; no active process | CEO resigns, including during cooldown | CEO null; former CEO wage zero; automatic vacancy voting |
| Ordinary voting | Valid vote without strict majority | Ordinary voting continues |
| Ordinary voting | New candidate crosses strict majority | Voting closes; cooldown anchor recorded; CEO offer pending; incumbent remains |
| Ordinary voting | Incumbent crosses majority | Planning default: close as incumbent retained, no offer; record cooldown |
| Ordinary voting | 48h deadline reached, no winner | Process ends with incumbent; cooldown begins at logical voting conclusion |
| Ordinary voting | Incumbent resigns | CEO null; convert existing process to continuous vacancy voting; preserve valid votes; remove ordinary deadline |
| Offer pending; serving CEO | Recipient accepts before expiry | Atomic succession; close process; new CEO; ordinary gating still applies |
| Offer pending; serving CEO | Recipient declines or offer expires | Unsuccessful process ends; incumbent remains; ordinary gating applies |
| Offer pending; serving CEO | Incumbent resigns | CEO null; existing offer stays valid; process is now a vacancy process awaiting offer resolution |
| Vacancy voting | Valid vote without strict majority | Continue voting indefinitely |
| Vacancy voting | Eligible candidate crosses strict majority | Close current round; pause voting; issue one CEO offer; CEO remains null |
| Offer pending; CEO null | Recipient accepts | Install CEO; close vacancy process; ordinary gating applies |
| Offer pending; CEO null | Recipient declines or offer expires | Exclude failed candidate; clear their votes; preserve other valid votes; immediately resume same vacancy process |
| Any voting or offer state | Valid share transfer | Shares/ledger updated; reconcile live or resumable ballots; never implicitly appoint CEO; historical results unchanged |

If a former CEO resigns during an election and had already received votes as a retention candidate, the approved rule is to preserve votes. They may be nominated and offered the position again if still eligible, but never reinstalled without acceptance. The resignation itself does not implicitly cast or remove shareholder votes; the former CEO's personal shares, if any, remain theirs. This is a derived behavior, with the explicit edge case of a resigning incumbent who was a candidate flagged in section 15.

### 8.5 State transition diagram

```mermaid
stateDiagram-v2
    [*] --> Serving
    Serving --> OrdinaryVoting: eligible shareholder / gate satisfied
    OrdinaryVoting --> Serving: deadline or incumbent retained
    OrdinaryVoting --> OccupiedOffer: new candidate >50%
    OccupiedOffer --> Serving: accepted / new CEO
    OccupiedOffer --> Serving: declined or expired / same CEO
    Serving --> VacancyVoting: resign immediately
    OrdinaryVoting --> VacancyVoting: resign / preserve votes
    OccupiedOffer --> VacantOffer: resign / preserve offer
    VacancyVoting --> VacantOffer: candidate >50%
    VacantOffer --> VacancyVoting: declined or expired / clear failed candidate
    VacantOffer --> Serving: accepted / install CEO
```

The diagram intentionally omits orthogonal cooldown state and ordinary transactions; apply the gating rule separately. There is no arrow from a share transfer directly to a new CEO. There is no timed transition that grants an interim CEO. Voting is unavailable in both offer states.

### 8.6 Time, expiry and durable recovery

Use existing durable background job/expiry mechanisms and lazy resolution where necessary. All authoritative reads/actions that depend on deadlines must handle elapsed deadlines consistently, even when a scheduler is delayed or the Pi restarts. A deadline is a server-side fact, not a JavaScript countdown. An ordinary election logically ends at its recorded deadline if no candidate qualified earlier; a late cleanup job should not extend voting or arbitrarily extend the cooldown (planning interpretation). Handle chronological ordering of state changes at boundaries in one transaction or with equivalent serialized transitions.

A vacancy must not disappear due to a restart. The system must be able to recover an active ordinary round, continuous vacancy, outstanding offer, closed round, expiration, and cooldown from persisted state alone. Do not depend on in-memory intervals, ephemeral Discord interactions, or the browser remaining open. Recovery must be idempotent and produce at most one offer or resolution for each logical event.

## 9. Executive authority, resignation and membership consequences

### 9.1 The incumbent retains authority until they leave

With a serving CEO, ordinary elections and pending offers do not suspend the incumbent's normal powers. They retain the ability to run the corporation until a successor accepts or they resign. There is no caretaker mode or partial executive authority during a contested election. Do not automatically block otherwise-authorized corporate activity simply because shareholders are voting. Existing corporate closure and irreversible operations need a specific audit for compatibility with this rule (section 12).

The outgoing CEO loses all CEO-only permissions immediately when they are replaced or resign. No stale authenticated web session, open edit modal, old slash interaction, pending job-offer action, Discord role, or cached API response can authorize new CEO-only operations. Authorize at mutation time against the current record inside the relevant transaction.

### 9.2 Membership and wages (explicitly approved)

| Event | Corporate membership outcome | Wage outcome | Ownership outcome |
| --- | --- | --- | --- |
| Existing active employee accepts CEO offer | Becomes CEO; retain active membership | Existing wage retained | Unchanged |
| Eligible outsider accepts CEO offer | Automatically joins as active member and CEO | $0 wage | Unchanged |
| Former/inactive member accepts CEO offer | Restore/establish active membership; CEO | Planning default: $0 wage for rejoining | Unchanged |
| Incumbent overthrown by accepted offer | Becomes ordinary active member | Reset to $0 immediately | Unchanged |
| Incumbent voluntarily resigns | Becomes ordinary active member, may leave normally | Reset to $0 immediately | Unchanged |
| Incoming CEO already works elsewhere | Other employment unaffected | Other wages unaffected | Unchanged |
| Election ends without appointment | No membership change | No wage change | Unchanged |
| Share transfer (including selling all shares) | No membership change | No wage change | Only agreed holdings change |

Both voluntary and involuntary departure reset the outgoing CEO's wage to zero. This amendment is an explicit user decision, superseding earlier proposals to retain their wage. Do not delete the former CEO's employment automatically. They are free to leave like any other ordinary employee, and a subsequent CEO can manage their employment under existing policies. Resignation itself is not leaving the corporation, forfeiting shares, or dissolving the entity.

Pending employment offers, existing obligations, corporate assets, and other employee wages remain unaffected by succession. Existing job offer outcomes should continue to notify the actual original sender under the existing notification rules, not be reassigned to the new CEO. Verify that an outgoing CEO cannot use a previously authorized but not-yet-committed executive mutation after their authority is revoked. A valid, already-created job offer remains a corporate obligation/offer according to existing policy; do not cancel it merely because leadership changed.

### 9.3 Vacancy: no interim CEO or stewardship

During a vacancy, the corporation remains active but there is **no individual holding executive authority**. Do not assign power to the largest shareholder, founder, any ordinary employee, or a server administrator as an automatic interim CEO. A shareholder with 15% could be the largest holder without having a majority mandate; granting them treasury access would undermine the entire governance model. Even a shareholder with 100% does not acquire executive authority through holding shares alone: they must vote and accept the offer, which can occur immediately.

CEO-only actions must be unavailable while the CEO position is vacant. Audit all current web and Discord operations for this requirement, including but not limited to treasury payments authorized as CEO, corporate settings/branding changes, employment offers, wage changes, termination, and any closure operation requiring a CEO. Use a clear reason in user-facing errors (e.g. “This corporation currently has no CEO.”). Do not display misleading fallback CEO identities.

Automated operations continue under existing rules: scheduled payroll and its existing insufficient-funds behavior, corporate work revenue and ordinary work eligibility, current employment relationships, deposits/payments that do not require CEO approval, individual member actions, and shareholder trading. A vacancy neither pauses the economy nor creates new financial privileges. Corporate treasury balances are preserved; the lack of someone who can make a discretionary treasury payment is intentional. Existing admin powers that are explicitly independent of corporate executive authority remain unaffected.

### 9.4 Resignation edge cases

Resignation is a web action for the current CEO. A clear confirmation of the consequences is reasonable as a UI safeguard (not a new procedural approval). On confirmation the domain must validate current CEO identity and execute resignation atomically. Resignation cannot be blocked by an ordinary election cooldown, lack of a replacement, the CEO's current share ownership, an active vote, or an outstanding CEO offer.

| Situation at resignation | Required behavior |
| --- | --- |
| No succession process; no cooldown | Open automatic vacancy voting immediately |
| No process; ordinary cooldown active | Open automatic vacancy voting immediately, bypassing ordinary gate |
| Ordinary election active | Convert that same process to indefinite vacancy succession, preserve valid votes; do not reset voter effort |
| CEO offer pending | Remove CEO authority and reset wage; preserve outstanding offer and its original expiry; do not open voting alongside it |
| Resignation races with offer acceptance | Serialize against current CEO and offer state; if resignation commits first, acceptance installs CEO into vacancy; if acceptance commits first, former CEO can no longer resign as CEO |
| Resignation request repeated | Idempotent replay or clear stale-state error; do not start duplicate vacancies or affect a newly appointed CEO |

A CEO may resign even with zero shares. A resignation action from a former CEO must never resign the new incumbent. If an existing operation such as corporate leave attempts to remove an active CEO from membership, reconcile it with this dedicated resignation rule; do not permit a hidden bypass of the vacancy and wage transition. The user-facing leave flow may direct a CEO to resign first, depending on existing semantics, but the approved right to resign immediately must be preserved.

## 10. Visibility, access control and disclosure

### 10.1 Approved private-corporation succession permissions

A privately held corporation is not necessarily a private profile. The public profile, corporate directory and public succession status remain visible to the existing guild audience. “Public” here means accessible under the existing guild/application visibility rules; it does not imply anonymous internet-wide API access or cross-guild disclosure.

Roles are additive. A user who is both an employee and a shareholder receives shareholder privileges; a user who is both CEO and shareholder receives both sets of privileges. A CEO owning zero shares does not inherit shareholder-only rights simply by holding office.

| Succession information | Public | Employee only | Shareholder | CEO (even zero shares) |
| --- | :---: | :---: | :---: | :---: |
| Current CEO / vacant position | Yes | Yes | Yes | Yes |
| Succession in progress | Yes | Yes | Yes | Yes |
| Candidate identities | No | No | Yes | Yes |
| Live aggregate voting totals | No | No | Yes | Yes |
| Individual ballots (voter, candidate, committed share weight) | No | No | Yes | No* |
| Pending CEO offer recipient | No | No | Yes | Yes |
| Succession outcome | Yes | Yes | Yes | Yes |
| Historical election records | No | No | Yes | Yes |

\* A CEO who is also a shareholder can view individual ballots because they are a shareholder. The CEO's historical election access must likewise redact individual ballot evidence if they are not a shareholder. Server-side enforcement is required for both live and historical data. CEO privileges do not override this rule.

Public succession outcome means high-level outcome such as replacement accepted, incumbent retained, succession unsuccessful, CEO resigned, or vacancy filled, together with the resulting public current CEO state. Do not use a public outcome message to disclose a private candidate list, voting totals, individual ballots, or the identity of a declined/expired offer recipient who never assumed office. The specific winning recipient may become public as the new serving CEO after acceptance. This is a derived disclosure rule to keep the permissions consistent.

A non-shareholder candidate needs an exception to view and resolve their **own** CEO offer. That does not grant access to all candidates, individual ballots, other shareholders' holdings, or internal historical records. Display the information needed for informed acceptance without leaking otherwise restricted details. The same principle applies to share-offer recipients.

### 10.2 Open ballots among shareholders

Shareholders can see who voted for whom and how many shares each voter has committed. They can also see candidate totals and progress toward the absolute majority threshold. This transparency is intentional: it enables alliances, negotiation, and corporate politics. Secret ballots or anonymous voting are not part of this release.

A shareholder who sells their last share loses shareholder-only access immediately upon settlement, including individual ballot history. Their own transaction history and any offer they are a party to remain available under the appropriate independent access rules. Conversely, a new shareholder gains shareholder access even if they have not voted. Revalidate authorization for every protected read and mutation; do not rely on client-side hidden tabs or an OAuth role captured at session creation.

### 10.3 Private share ownership and offer visibility

The previous discussions approved succession visibility specifically, not a universal permissions model for all corporate data. Do not use this release to redesign every existing corporation tab or assume additional financial information must be public.

Recommended planning defaults for new share-trading UI: show a shareholder register to current shareholders and the CEO, including holdings and percentages; each user can view their own holdings regardless of employment. Public corporation identity and listing status continue to follow current behavior. Share-offer terms, prices, and resolution details are visible to the seller and intended buyer, with administrative auditing only to the extent already provided by the system. Do not automatically grant the CEO access to every private bilateral deal merely because they manage the corporation. Do not introduce public transaction feeds or market-price disclosures for privately held shares. Flag these new privacy defaults in the plan.

If the current checkout has an existing share-register visibility policy, identify its differences before changing it. Do not use a new election endpoint as an accidental workaround for existing restrictions.

### 10.4 Enforcement across channels

- Apply data permissions in the authoritative backend and API response shaping, not solely in React components. Never send individual ballots to a non-shareholding CEO and rely on the frontend to hide them.
- Scope authorization by both guild and corporation; independently check employee status, ownership, CEO status and recipient identity as applicable. Handle role overlap and role changes.
- Apply the same policy to historical records, notification payloads, link previews, cached client responses, public Discord forum listings and any downloadable data. Do not publish sensitive ballot details into broadly visible Discord channels.
- Keep user-specific/private response caching consistent with authorization and session boundaries. Refresh or invalidate client state when a holding changes, a CEO changes, or a process resolves. A stale view is never authority to perform an action.
- Do not grant broad internal access to server administrators through these new features without an existing independent authorization basis. Administrative audit and investigation capabilities are separate from corporate governance rights.

## 11. Website, Discord and notifications

### 11.1 Channel responsibilities (approved for succession)

| Action | Website | Discord |
| --- | :---: | :---: |
| Initiate ordinary succession | Yes | No new slash command |
| Resign as CEO | Yes | No new slash command |
| Cast, change or clear a vote | Yes | No new slash command |
| View detailed election progress | Yes | No new slash command |
| Accept or decline a CEO offer | Yes | Yes, existing interactive notification flow |
| Receive election notification | Yes | Yes, DM delivery where available |
| Receive succession results | Yes | Yes, DM delivery where appropriate |

Do not introduce `/vote`, `/succession`, `/resign`, `/nominate`, `/appoint`, or any other succession slash command. Do not reintroduce redundant commands previously removed. Discord remains useful because it reaches users without requiring them to continually check the website, not because it must duplicate the entire web interface.

For private share trading, use the website-first planning default in section 3.1; receiving and resolving share offers should use the existing notification pattern across both channels. Existing incorporation, work, balance, payment, employment, and profile commands retain their purpose. No unrelated command cleanup is required here.

### 11.2 Website functional surfaces

Use the established CorpBot design and route structure. Exact visual layout is delegated to Grok Build; this document specifies information and behavior, not a new design system or pixel-level mockup. The user previously preferred a dedicated Notifications page, a compact notification bell/count, a “Review” action for interactive notifications, and concise informational rows. Do not replace that existing structure with a new heavyweight inbox.

The corporation profile must communicate its current CEO or vacancy, and whether succession is underway. When the viewer is authorized, a succession surface should show:

- Voting or offer status, ordinary voting deadline where applicable, or an indication that vacancy succession continues until resolved.
- Outstanding shares and the exact number of votes needed to win, along with aggregate candidate support and visual progress toward an absolute majority (not just a percentage of votes cast).
- The viewer's current holdings, currently committed votes, and uncommitted voting power, where the viewer is a shareholder. Clearly distinguish new shares from votes already committed.
- Candidate selection supporting existing candidates and write-in search for an eligible same-guild user; selecting a candidate submits or updates a vote in a deliberate action, without a separate nomination step.
- Current ballot and the ability to change it while voting is open; clearing a ballot is a planning default.
- Individual vote breakdown for shareholders only, and historical records according to section 10.
- The pending CEO offer state for authorized viewers, clearly distinguishing an elected/selected candidate from the actual serving CEO. Do not present “new CEO” before acceptance.
- Initiate succession when a shareholder qualifies and the ordinary gate permits it. Explain blocked initiation due to an active vote, pending offer, or remaining cooldown. Show exact eligibility based on current holdings.
- A resignation action accessible to the actual current CEO, with a concise consequence explanation (immediate vacancy if no successor accepts, loss of authority, wage reset). This is not subject to the ordinary gate.

Examples of helpful concise state labels: “Voting in progress,” “Awaiting CEO offer response,” “CEO position vacant — succession in progress,” “Election ended — no majority,” and “Succession complete.” These are illustrative, not prescribed copy. Avoid implying that a vacancy will expire or that voting is possible while an offer remains unresolved.

The share-trading surface should let an authorized owner see their holding, create a bilateral offer for an eligible recipient, review exact terms, and inspect/rescind their own pending outbound offers. The buyer sees incoming offers in Notifications and can accept or decline. If the seller no longer owns enough shares or the buyer cannot pay, show a useful error instead of silently altering the deal. A shareholder without employee membership must still be able to use shareholder functions. A zero-share CEO should still have access to executive functions, but cannot submit shareholder actions.

Use normal loading, empty, error, unauthorized and expired states. The backend response is authoritative; a timer or stale local state must not grant rights. Handle simultaneous Discord and web resolution by refreshing to the committed outcome.

### 11.3 Notification events and intended recipients

Reuse the existing durable notification infrastructure, including interactive offer records, dedupe keys, website state and DM synchronization. Separate the types of job offer, share offer and CEO offer. A CEO offer is generated by a completed vote, not sent by the incumbent or initiating shareholder in their personal capacity.

| Event | Intended recipients / purpose |
| --- | --- |
| Ordinary succession begins | Current shareholders; inform them of the election and link to vote. Notify the incumbent as appropriate to their executive role (planning default). |
| Vacancy succession begins or ordinary election converts | Current shareholders; prompt participation in filling the vacant position. Avoid duplicate initiation messages if they already received notice of the same election. |
| Vacancy remains unresolved | Periodic, deduplicated reminders to current shareholders to participate or revisit voting; no per-vote notifications. |
| New shareholder joins during active succession | Planning default: make the active process immediately visible on the website; include them in subsequent relevant reminders, without a requirement for a separate DM for every share acquisition. |
| Candidate appears on ballot | No nomination notification to candidate, voters or public audience merely for a vote. |
| Vote is changed or removed | Update authoritative web state; no notification spam for routine vote changes or trading-induced caps. |
| Candidate attains strict majority | Exactly one interactive CEO offer to the winning candidate. Relevant shareholders/CEO can see pending state under visibility rules. |
| CEO offer accepted | Outcome to recipient and relevant shareholders/affected CEO(s), with public corporation profile updated to reflect actual current CEO. |
| CEO offer declined/expired | Update recipient interaction and notify relevant shareholder/CEO participants as appropriate to the outcome; resume vacancy voting if needed. Do not publicly expose failed candidate identity. |
| Ordinary election expires without winner | Inform relevant shareholders/CEO; keep incumbent. |
| Share offer created | Exactly one interactive notification to intended buyer/recipient. |
| Share offer accepted/declined/rescinded/expired | Update both surfaces; notify the relevant original seller and recipient under existing offer notification conventions. |

Where the event recipient list was not explicitly finalized, use the least-spamful reasonable default consistent with the approved need to notify shareholders and protect candidate privacy. A notification to an otherwise unauthorized viewer must not expose protected internal details. Do not publish election activity into shared Discord corporation channels merely because the corporation has a public forum post.

**Planning default for reminders:** At most one periodic vacancy participation reminder per eligible shareholder per 24 hours of unresolved vacancy, and only while voting is open; no reminders to vote when an offer is pending. Re-evaluate recipients against current holdings and authorization. Exact cadence and whether already-voted shareholders should receive reminders are delegated defaults; avoid repeated reminders when there is no new useful action. Do not implement escalating vote thresholds or inactivity governance through reminders.

### 11.4 Interactive notification resolution and reconciliation

Persist the offer and notification intent as part of the domain transition. Discord DM sending or message editing must happen through existing durable delivery/reconciliation mechanisms outside the economic transaction. Failure to deliver a DM must not roll back a committed offer, extend its validity, block voting resolution, or prevent website acceptance.

Use stable notification/offer identity, actor binding, guild context and replay protection. A website acceptance and a Discord button click resolve the same state; only one can win. Existing DM conventions (guild identification, notification ID and website review link) should be retained and reconciled after an outcome. Disable or replace actionable controls once an interaction is resolved, but still reject stale clicks server-side even if a DM could not be edited. Use existing footer/link reconciliation rather than building a second system.

Dedupe examples (conceptual only): one CEO offer notification per offer ID; one outcome event per offer/resolution; one succession start notice per process/recipient; one reminder per bounded reminder interval/recipient. Do not key outcome dedupe solely on a mutable current CEO identity. Historical sender and recipient information must not change when executive office changes.

## 12. Persistence, authorization and existing-system integration

### 12.1 Domain architecture and authoritative data

Review the current implementation before choosing a schema. At minimum, persisted state must support the following information, either directly or through normalized relationships and durable audit records:

| Domain | Required conceptual data |
| --- | --- |
| Corporation and ownership | Stable guild/corporation IDs, current nullable CEO, immutable founder, actual outstanding share total, integer holdings, membership/wage state |
| Share offer | Guild/corporation, original seller, intended recipient, quantity, total price, creation/expiry, terminal state, resolution/transaction reference |
| Succession process | Guild/corporation, ordinary or vacancy mode, initiator/reason, initiation and resolution timestamps, process status, active round/offer references, result |
| Voting round | Process/round identity, start, ordinary deadline if applicable, close timestamp and reason, candidate/ballot commitments, immutable final result |
| Live/resumable ballot | Voter, candidate, committed share weight, updates; enough information to apply downward caps and prevent automatic restoration after trades |
| Candidate exclusions | Process-specific unsuccessful candidates and reason, durable across resumed vacancy rounds |
| CEO offer | Process and winning-round link, exact recipient, creation/expiry, resolution and resulting authority change, historical voting evidence |
| Cooldown | Authoritative voting-conclusion anchor and effective policy duration, or derivable equivalent; no dependence on frontend timers |
| Notifications/audit/receipts | Stable logical event IDs, actors, scope, outcomes, replay protection, delivery and reconciliation metadata |

Use existing financial and corporate history infrastructure wherever it is adequate. Maintain the distinction between frozen historical ballot evidence and mutable commitments. Do not derive historical winning support from present-day holdings or current candidate lists. Preserve prior election records even when a shareholder later exits, and disclose them according to current viewer permissions.

Use database constraints, transactional validation or both to enforce unique active succession, one active voting round, at most one pending CEO offer, and no overlapping voting and pending offers. Foreign keys and guild/corporation validation must prevent cross-guild references. Enforce exact stored quantities, valid state transitions and terminal-state immutability. Data integrity must not depend on notification delivery order.

### 12.2 Authorization matrix for actions

| Action | Authorized actor | Important checks |
| --- | --- | --- |
| Create private share offer | Holder of shares being offered | Actual holdings, guild, recipient and terms |
| Accept/decline share offer | Exact offer recipient | Pending, expiry, current eligibility; settlement revalidation on accept |
| Rescind share offer | Original seller | Pending and not expired |
| Start ordinary succession | Current shareholder holding at least 10% | Corporation has serving CEO; no active election/offer; cooldown elapsed |
| Vote/change/clear ballot | Current shareholder with positive holdings | Active voting; current holdings; candidate eligibility/exclusion; guild |
| View individual ballots | Current shareholder | Not granted by employee/CEO/admin role alone |
| Resign | Current CEO | Current identity at commit; no ordinary initiation gate |
| Accept/decline CEO offer | Exact elected recipient | Pending/unexpired and current process; eligibility; no current shareholding requirement |
| CEO-only corporate mutation | Actual serving CEO | Reject when CEO null or actor no longer holds office |
| Advance deadlines/automated vacancy workflow | Authoritative backend jobs/domain transitions | Idempotent; do not act as human CEO or issue unapproved discretionary payments |

The agent should inventory every mutation already in the codebase that touches corporation ownership, memberships, wages, treasury, profile, and lifecycle. Prefer a shared authorization helper where that fits current architecture. Identity supplied by a browser or Discord interaction is not sufficient proof of permission to target an arbitrary record. Check the authenticated actor and all related objects inside their guild scope.

### 12.3 Existing corporate systems that must be audited

- **Founding and migration:** Preserve founder identity, current CEO, issued totals, holdings, treasury, and membership. New corporations retain their existing approved initialization behavior. Remove constraints or logic that prevent a CEO from owning zero shares or a corporation from having a null CEO while active. Do not mint shares or alter old holdings to satisfy a legacy assumption.
- **Member management:** CEO resignation must be distinct from ordinary employee leave. Existing termination/leave behavior must not silently destroy shares or remove the serving CEO without vacancy handling. A shareholder with no employment remains eligible to trade and vote. Ensure member views distinguish CEO from founder/shareholder.
- **Payroll and wages:** Wage resets for departing CEOs are committed with leadership changes. Preserve the existing schedule, calculations and handling of already incurred/processed obligations. If payroll and succession happen concurrently, each cycle sees a consistent wage state according to the existing transactional payroll cutoff. Do not rewrite historical payouts. No special payroll cycle or new reserve is introduced.
- **Work and corporate revenue:** An active corporation can continue to be an employer during a vacancy. Existing `/work`, `/w`, `!work`, `!w`, employer eligibility, user-level cooldown and Corporate Revenue Rate remain unchanged. Remove hidden CEO-required assumptions from automated revenue paths only where they would wrongly halt an otherwise eligible operation. Do not redesign the economy formulas.
- **Treasury and payments:** Treasury identity and balance survive succession. Existing authorized discretionary spending belongs to the actual serving CEO. During vacancy, CEO-only disbursement is unavailable. Incoming transfers and scheduled operations continue if already authorized by existing non-CEO rules. No new CEO or shareholder gets personal ownership of corporate cash.
- **Employment offers and notifications:** Existing pending job offers remain valid under existing rules after leadership changes; acceptance/outcome still belongs to the original sender/recipient semantics. Do not replace outstanding offer sender identities with the current CEO. Recheck permissions for new CEO-only actions and any rescind action according to its existing policy.
- **Corporate profile and publication:** Keep public listing, thread identity, profile, logo, name and stable links. Reflect current CEO or vacancy accurately in the public site and existing Discord publication. Use asynchronous durable updates as needed; a stale external profile must not affect authority. Former founder/CEO cannot edit branding based on historical identity.
- **Corporation closure/dissolution:** Inspect actual current policy and code. This release does not define a new dissolution system, treasury liquidation, shareholder compensation or emergency intervention. Preserve existing approved closure requirements where compatible, but identify any conflict once multiple owners exist, a CEO has zero shares, or succession is active. In particular, avoid silently allowing an outgoing CEO to destroy corporate assets or bypass a vote through a previously founder-only assumption. If existing closure permits a behavior that materially conflicts with shareholder governance, surface that as a product blocker rather than inventing new liquidation rules. Any valid closure must prevent subsequent offers/votes from mutating the closed entity and resolve or invalidate pending interactions safely. Do not automatically dissolve a corporation simply because it is leaderless.
- **Guild membership / removal:** Identify actual semantics for users who leave or are removed from the guild and for a current CEO becoming ineligible. If current lifecycle removes the CEO, route it through the same vacancy transition rather than leaving an unusable authority reference. Do not create an unapproved policy confiscating inactive or departed users' shares. See section 15 for the planning boundary.
- **Existing API gateway and session model:** Extend shared contracts, authorized Pi domain/API handlers, existing Netlify gateway allowlisting and web routes. Keep the Pi authoritative. Do not rely on a Netlify/browser state store to implement offer resolution or voting timers.

### 12.4 Reliability, race conditions and transactions

All economically or constitutionally important changes must be atomic: share trade + monetary posting + vote caps; winning vote + close + offer creation; acceptance + role changes + wage changes + resolution; resignation + wage reset + vacancy transition; failed vacancy offer + candidate exclusion + vote invalidation + voting resumption. Persist notification intent with these changes, but do not hold database transactions open while waiting for Discord network calls.

Check and handle replay before repeating mutable effects. Keep logical idempotency keys stable across retries where existing conventions permit. A retry of an accepted offer must return the original result, not create a new purchase or appointment. A stale actor request must not apply to a newer round, offer or CEO. Determine how existing replay receipts and immediate transactions can be reused without nested transaction bugs or non-atomic writes.

Use a single source of truth for time. Make status transitions monotonic except for the explicitly modeled vacancy voting resumption (which starts or reopens a new round within the same process). Never reopen a completed historical round and mutate its final result. Ensure start, expiry and accept transitions are safe if two jobs or processes act at once. If there is a crash after commit but before delivery, durable notification intents allow recovery without duplicate effects.

### 12.5 Recommended implementation dependency order

This is a planning aid, not a demand for particular commits or file layout. The agent should adapt it to the actual checkout:

1. Audit current schema, data invariants, authority checks, membership/payroll/closure semantics, notification and ledger machinery; identify blockers and write regression tests for existing behavior.
2. Separate CEO identity from ownership assumptions; introduce nullable authority and safe role/membership handling without breaking current corporations. Define migration/backfill and guild boundaries.
3. Implement private share offer persistence, transactional settlement, audit, notifications and necessary holding mutation hooks. Ensure ownership may move completely away from the CEO without role change.
4. Implement succession process/round persistence, voting, candidate lookup, dynamic commitment caps integrated into share settlement, strict majority, cooldown and durable deadline handling. Keep partial feature rollout behind safe internal staging if exposing only half the invariant would be dangerous.
5. Implement CEO offers, atomic appointment, immediate resignation, continuous vacancy resumption, unsuccessful candidate exclusions, payroll and permission integration. Exercise share trades during both voting and paused-offer states.
6. Extend shared API contracts, authenticated web controls, data visibility policy and existing notification delivery. Keep Discord governance slash-command count unchanged.
7. Perform migration/restart/concurrency/security testing and verify end-to-end web and Discord paths against a realistic guild fixture. Confirm no unrelated work/economy regression and safe operational rollout.

## 13. Acceptance and regression test requirements

The following scenarios are minimum behavioral coverage. Use the repository's actual testing framework and fixture conventions. Tests should assert authoritative persisted state, balances, holdings, permissions, event counts and visibility, not merely HTTP status codes or UI strings. Where concurrency is difficult to test directly, prove that the production transaction design enforces equivalent serialized outcomes and add targeted race tests.

### 13.1 Ownership and private share trading

| ID | Scenario | Expected result |
| --- | --- | --- |
| T01 | Existing corporation has legacy issued total other than 1,000 | Migration preserves actual share total, owner holdings, CEO and balances |
| T02 | Founder sells all shares | Founder remains CEO with zero shares; buyer does not become CEO |
| T03 | Nonemployee receives shares | Can hold/trade/vote; not auto-employed |
| T04 | Employee leaves while holding shares | Employment ends under existing rules; ownership persists |
| T05 | CEO with zero shares tries to sell shares or vote | Rejected as non-holder; CEO management remains authorized |
| T06 | Valid paid offer accepted | Exact shares move, buyer debited, seller credited, treasury unchanged |
| T07 | Valid zero-price gift accepted | Shares move, no currency movement or artificial monetary ledger entry |
| T08 | Quantity zero, negative, fractional or unsafe | Creation rejected without side effects |
| T09 | Negative, fractional or unsafe price | Rejected under existing whole-currency rules |
| T10 | Seller offers more shares than presently owned | Rejected at creation |
| T11 | Seller has overlapping pending offers | No reservation; only settlements backed by current holdings can succeed |
| T12 | Seller's holdings fall below offer quantity before accept | Reject atomically; no buyer debit or partial share movement |
| T13 | Buyer lacks funds at acceptance | Reject atomically; no ownership change or partial ledger movement |
| T14 | Seller rescinds, buyer declines, or offer expires | Terminal outcome; no holdings or currency changes |
| T15 | Another user attempts to accept/decline or rescind | Rejected unless authorized for that specific action |
| T16 | Offer from another guild targeted by forged request | No data disclosure or mutation |
| T17 | Concurrent overlapping acceptances | Never oversell; exact outstanding count and nonnegative holdings preserved |
| T18 | Accept races with rescind or expiry | Exactly one terminal resolution; at most one settlement |
| T19 | Repeated acceptance via web and Discord | One transfer and one monetary transaction only; stable outcome |
| T20 | Corporate treasury or CEO changes after a valid personal share offer | No change to personal offer terms or ownership unless actual eligibility/holdings change |

### 13.2 Initiation, ballot and majority

| ID | Scenario | Expected result |
| --- | --- | --- |
| T21 | With S=1,000, shareholder has 99 vs 100 shares | 99 cannot initiate; 100 can, if gate satisfied |
| T22 | Odd denominator S=101, shareholder has 10 vs 11 | 10 cannot initiate; 11 can |
| T23 | Shareholder with one share votes during active election | Vote permitted; initiation threshold does not apply to voting |
| T24 | Non-shareholder employee or CEO attempts to vote | Rejected; role is not a source of votes |
| T25 | Initiator sells below 10% after valid start | Election continues; voting commitments reconcile |
| T26 | Shareholder with 501 of 1,000 starts and votes | Immediate round conclusion and CEO offer, not immediate appointment |
| T27 | Candidate receives exactly 500 of 1,000 votes | No winner |
| T28 | Candidate receives 300 of 1,000, 400 total votes cast | No winner; turnout-based majority is not sufficient |
| T29 | Equal 50/50 shareholders disagree | No winner; both must support same candidate to exceed threshold |
| T30 | Vote for eligible new person | Write-in candidate added and vote recorded atomically; no nomination notification |
| T31 | Vote for bot, ineligible/cross-guild user, or excluded candidate | Rejected; no vote or offer |
| T32 | Candidate owns zero shares and is not employee | Eligible; winning candidate receives offer and can accept |
| T33 | Voter switches candidates or repeats vote | Old weight removed; no duplicated votes |
| T34 | Voter clears ballot (if default adopted) | Commitment removed; denominator unchanged |
| T35 | Ordinary election deadline with no majority | Incumbent remains; process closes and cooldown is anchored to conclusion |
| T36 | Vote arrives at/after ordinary deadline, worker has not run | No late vote or winner; resolve deadline consistently |
| T37 | Incumbent wins absolute majority | Proposed retention behavior: no new appointment, offer, or wage reset; cooldown recorded |

### 13.3 Dynamic voting and trading during succession

| ID | Scenario | Expected result |
| --- | --- | --- |
| T38 | Seller commits 45 and sells 10 of 45 shares | Stored commitment caps at 35 |
| T39 | Seller commits 40 of 60, sells 10 | Stored commitment stays 40; still backed |
| T40 | Buyer has 45 votes, acquires 10 more shares | Commitment remains 45; no offer solely from transfer |
| T41 | Same buyer explicitly updates vote | Commits current 55 shares; strict majority triggers offer |
| T42 | Seller loses all shares, later reacquires shares | Lost commitment does not automatically restore |
| T43 | Gift during voting | Same cap/uncommitted-acquisition rules as paid trade |
| T44 | Vote and share transfer race | Serializable outcome based on commit order; no duplicated voting power |
| T45 | Concurrent votes qualify a candidate | Exactly one closed result/offer; no later ballots accepted while pending |
| T46 | Shares change hands after winning result | Historical result and offer remain valid; no new automatic vote |
| T47 | Shares sold/reacquired during vacant pending offer, candidate declines | Resumable commitments obey minimum intervening holdings, not just final holding; other votes preserved |
| T48 | Old holder sells last share during ordinary voting | Shareholder ballot/visibility privileges lost; CEO status unchanged if applicable |

### 13.4 CEO offers, cooldowns and authority

| ID | Scenario | Expected result |
| --- | --- | --- |
| T49 | Candidate nominated but never wins | No candidate notification or consent request |
| T50 | Candidate wins (including self-vote) | Exactly one interactive 24-hour CEO offer; no executive authority until acceptance |
| T51 | Non-recipient accepts from tampered link/DM | Rejected, offer remains valid for actual recipient |
| T52 | Winning candidate accepts before expiry | Atomic authority transfer, membership and wage effects, unchanged shares/treasury |
| T53 | Winning candidate declines or expires, incumbent remains | Process ends unsuccessfully; no role/wage changes |
| T54 | Candidate accepts at or after expiry before cleanup job | Rejected; expiry processed consistently |
| T55 | Candidate no longer eligible when accepting | No appointment; process resolves safely under eligibility policy |
| T56 | Candidate accepts via web then clicks old Discord action | Idempotent outcome; no repeated appointment or wage reset |
| T57 | Shareholder initiates during active ordinary vote | Rejected |
| T58 | Cooldown elapsed but CEO offer remains pending | New election rejected |
| T59 | Offer resolved early but cooldown remains | New election rejected until cooldown ends |
| T60 | Both cooldown elapsed and offer resolved | Ordinary election may start if otherwise eligible |
| T61 | Hypothetical policy durations differ (cooldown 48h, offer 72h) | Pending offer blocks election after 48h; no overlap |
| T62 | Outgoing CEO issues stale privileged request after acceptance | Rejected against current authoritative CEO |
| T63 | Old CEO had nonzero wage | Reset to zero upon involuntary replacement; remains ordinary member |
| T64 | New CEO existing active employee | Existing wage and shares retained |
| T65 | New CEO eligible outsider | Active membership created, wage zero, shares unchanged |
| T66 | New CEO has employment elsewhere | Other corporation employment and wage unaffected |
| T67 | Pending job offer predates leadership change | Remains governed by existing offer terms; outcome targets original sender |

### 13.5 Resignation and vacancy

| ID | Scenario | Expected result |
| --- | --- | --- |
| T68 | CEO resigns normally or during cooldown | Immediately loses authority, wage zero, remains ordinary member; automatic vacancy voting |
| T69 | Zero-share CEO resigns | Same result; no shareholding prerequisite |
| T70 | CEO resigns while ordinary election active | Preserve process and valid votes; remove deadline; continuous vacancy voting |
| T71 | CEO resigns while CEO offer pending | Offer remains valid with original expiry; CEO null; voting remains paused |
| T72 | Pending candidate accepts after incumbent resigns | Vacancy filled; no second former-CEO demotion or wage reset |
| T73 | Pending candidate declines after incumbent resigns | Resume vacancy voting immediately; candidate excluded; other votes preserved |
| T74 | Vacancy reaches 48h with no majority | Voting continues; no plurality fallback or reduced threshold |
| T75 | Vacant corporation has only 1% participating | No appointment; continuous succession remains active |
| T76 | Largest shareholder is minority during vacancy | No interim executive access or treasury permission |
| T77 | Majority shareholder during vacancy votes for self and accepts | Can fill vacancy immediately; no ordinary cooldown delays continuation |
| T78 | Vacant offer expires and ordinary cooldown would still be active | Resume same vacancy process without waiting; never overlap pending offer and voting |
| T79 | Voter tries to nominate previously declined/expired candidate in same vacancy | Rejected; candidate remains excluded for that process |
| T80 | Subsequent independent ordinary election after a prior failed offer | Candidate exclusion is not permanent across processes |
| T81 | Multiple pending/resolved vacancy offer attempts | At most one pending offer; history preserved; process continues until acceptance |
| T82 | Vacancy with payroll due, work revenue and trading | Automated operations continue; CEO-only actions fail |
| T83 | Former CEO resign request races with acceptance | Serialized; never removes newly appointed CEO or creates a second process |
| T84 | Repeated resignation request | No duplicate vacancy or unintended effect on new CEO |

### 13.6 Visibility, persistence and delivery

| ID | Scenario | Expected result |
| --- | --- | --- |
| T85 | Public/employee-only viewer opens corporation | Can see current CEO, vacancy/succession status and public outcome; not private candidates or ballots |
| T86 | Shareholder views election | Sees candidate list, totals, individual voter commitments and authorized history |
| T87 | CEO with zero shares views election | Sees CEO-authorized totals/candidates/history; no individual ballots, including through historical/API responses |
| T88 | CEO also owns a share | Receives shareholder-level ballot visibility |
| T89 | Shareholder sells last share while viewing election | Subsequent protected API reads denied/redacted; stale UI cannot vote |
| T90 | Nonshareholder receives CEO offer | Can review/resolve own offer without acquiring access to individual ballots |
| T91 | Failed candidate outcome public | No leak of restricted recipient identity or ballot evidence |
| T92 | Cross-guild election/offer IDs passed to read or mutation | No disclosure or mutation |
| T93 | Restart during active ordinary election | Votes, deadline and cooldown-related state recover correctly |
| T94 | Restart during pending CEO/share offer or after deadline | Expiry and resolution recover once; stale accepts rejected |
| T95 | Restart in continuous vacancy with excluded candidates | Voting process, ballots, exclusions and applicable paused state recover |
| T96 | Discord DM delivery fails | Offer/election authoritative state persists; web flow still usable |
| T97 | Notification delivery retry or web/Discord resolution race | Deduped interaction/outcome, synchronized UI, no repeated effects |
| T98 | Vacancy reminder runs repeatedly or while offer pending | Bounded deduplication; no vote reminders while voting unavailable |
| T99 | Public forum/profile after succession/resignation | Stable corporation identity/thread; correct current CEO/vacancy; no private ballot disclosure |
| T100 | Existing work, payment, payroll, employment and profile flows after migration | Existing behavior preserved except the explicit new authority/wage/vacancy requirements |

Add tests for any discovered current lifecycle/closure conflicts and implementation defaults adopted by the plan. Use varied outstanding share totals rather than hardcoding 1,000 into vote logic. Include realistic role combinations (founder but no longer CEO, nonemployee shareholder, CEO with zero shares, inactive member, multiple corporate employments).

## 14. Explicitly deferred features and future compatibility

The following are **not** requirements for this implementation. The design should not create unnecessary obstacles to them, but speculative future functionality is not justification for a larger initial implementation.

| Deferred area | Direction or rationale |
| --- | --- |
| Public trading and IPOs | Future publicly listed corporations may have seller-priced public listings. Current transfers are private bilateral offers. Do not build the exchange now. |
| Public corporation disclosure | Provisional future direction: expose candidate list, live aggregate totals and pending CEO offer recipient publicly for listed corporations because these affect the market; keep individual ballots shareholder-only. Revisit historical disclosure, financial statements and shareholder register when actually designing public markets. |
| Other corporations owning shares | Existing long-term architecture anticipates it. Current actor/vote design is user-oriented; future corporate ownership will require a deliberate representation and authority policy. Do not silently treat corporate holdings as a human CEO's personal votes. |
| New issuance / capital raising / dilution | Not a secondary sale; proceeds and voting denominator would need separate rules. No issuance now. |
| Governance configuration | Future thresholds and durations may be configurable. It is not decided whether a guild admin, CEO, founder at incorporation, or shareholder process controls them. Maintain centralized policy constants and distinguish cooldown from offer validity. |
| Inactivity governance | Possible future “vote of inactivity” or other targeted mechanism if prolonged vacancies become a real problem. No reduced majority thresholds, inactivity removal, automatic reassignment or forced share forfeiture now. |
| Interim CEO / stewardship | Explicitly rejected for this release. No largest-shareholder automatic authority or administrator-appointed substitute. |
| Advanced ballots | No separate nomination period, confidence vote, split voting (under default), proxy, ranked-choice or plurality fallback. |
| Activity/tenure restrictions | No automatic eligibility score for candidates. Acceptance is the required expression of willingness, subject to guild eligibility. |
| Further notification features | No nomination spam, public channel election announcements, custom governance notification preference system or separate candidate campaign tools required. |

Public trading should not change the fundamental mechanics already approved: shares can trade throughout succession, live voting commitments respect ownership, completed results remain binding, majority means outstanding shares, and an explicit offer acceptance transfers authority. Keep disclosure policy separate from eligibility and settlement. Buying a single share may grant shareholder-only visibility; treat such visibility as an ownership privilege, not a strong secrecy guarantee. Do not freeze a future public market to protect an election.

## 15. Decision audit, planning defaults and acknowledged limitations

### 15.1 Confirmed product decisions (consolidated checklist)

- [x] Seller-initiated private offers only; whole existing shares; zero-price gifts; no reservations; current holdings/funds revalidated on acceptance; rescindable offers; no issuance or fees.
- [x] CEO can own zero shares; transferring shares never automatically transfers CEO authority.
- [x] Ordinary shareholder initiation requires at least 10% of all outstanding shares; any shareholder can vote after initiation.
- [x] Direct candidate election, not a vote of no confidence; no special appointment path for majority holders.
- [x] All succession uses strict majority of all outstanding shares; no reduced threshold or plurality fallback.
- [x] Ordinary voting lasts up to 48 hours; write-ins available throughout; votes can change until conclusion; majority closes the vote immediately.
- [x] Share transfers remain unrestricted; selling caps existing committed votes; newly received shares remain unvoted until explicit action; atomic transfer and voting reconciliation.
- [x] No candidate nomination notifications or mandatory pre-ballot consent; elected candidate receives a real CEO offer; every actual new appointment requires acceptance.
- [x] CEO offer expiry 24 hours; voting unavailable while pending; final result binding despite subsequent share transfers.
- [x] Ordinary cooldown 24 hours from voting conclusion; a new succession election cannot begin until the cooldown has elapsed AND the CEO offer has been resolved.
- [x] CEO retains authority during ordinary voting and pending offer unless resigning; CEO may resign immediately at any time.
- [x] Vacancy automatically triggers continuous succession; no interim authority; CEO-only actions unavailable; automated operations continue; no ordinary cooldown between resumptions of the same vacancy process.
- [x] Active election converts to vacancy succession on resignation, preserving votes; outstanding CEO offer remains valid; otherwise automatic voting begins immediately.
- [x] Declined/expired offer ends an occupied process unsuccessfully or resumes a vacant process immediately; exclude failed candidate for remainder of process, clear their votes, preserve other valid votes.
- [x] Existing employee accepting retains wage/shares; outside CEO joins with zero wage; other employment unchanged; outgoing CEO becomes ordinary employee with wage reset to zero in both resignation and replacement; ownership/assets/other obligations unaffected.
- [x] Open individual ballots among shareholders; private succession disclosure matrix; future public market disclosure can differ without changing governance.
- [x] Web-first governance; no new succession slash commands; Discord/web notifications and interactive CEO offers.

### 15.2 Details not separately approved; proposed planning defaults

The earlier conversations settled the core mechanics, but did not settle every implementation detail. The following are deliberately explicit. They are not invitations to expand scope. Grok Build should include them as assumptions/recommendations and escalate only where they affect significant product behavior or conflict with current code.

| Item | Recommended planning default / issue to verify |
| --- | --- |
| Private share offer validity | Seven days, as originally proposed; independently set from CEO offers. |
| Share trading entry points | Website-first, no new slash commands, with Discord/web offer response. Earlier slash-command suggestions were not confirmed. |
| Share offer parties and settlement failure | User-to-user within same guild, no self-transfer, insufficient holdings/funds leaves pending for retry before expiry. Existing guild eligibility/closure may require other terminal outcomes. |
| Ballot allocation and clearing | One candidate per shareholder, explicit vote commits all currently held shares; allow clearing without separate abstention candidate. Split allocation was not agreed. |
| Incumbent receives a strict majority | Treat as retention, close without offering the existing position or resetting wage; cooldown applies. |
| Resigning incumbent already a candidate | Preserve valid ballots as approved; if they later win in vacancy they must accept a fresh offer. Do not automatically reappoint. |
| Former employee joins as CEO | Restore active membership at zero wage unless already active; preserve shares. |
| Cooldown after final vacancy appointment | Anchor to final round conclusion, and require offer resolved, consistent with ordinary policy. Earlier failed vacancy rounds do not impose delays on continuation. |
| Timing of late expiry processing | Use recorded logical deadline as conclusion if vote expires naturally; stale scheduler does not extend voting or cooldown. |
| Private share register / trade disclosure | Proposed register visible to shareholder/CEO; deal terms private to parties, subject to existing independent audit access. Verify current policy. |
| Reminder cadence and recipients | Bounded 24-hour vacancy reminders while voting open, deduped per recipient; exact event audiences beyond approved requirements delegated to plan. |
| Guild departure or candidate invalidity | Revalidate at vote/acceptance; handle definitive invalidity safely, distinguish transient lookup errors. Reuse established membership policy; do not confiscate shares. Inspect whether departure of a CEO already triggers a removal transition and wire vacancy handling accordingly. |
| Closure/dissolution | Existing approved closure policy is not rewritten here; verify that it works with multi-owner/zero-share-CEO/vacant states. If there is a material conflict, flag it before implementation. |
| Exclusion in very long vacancy | Approved exclusion lasts for the entire succession process, which may be indefinite. No automatic reset or opt-back-in workflow was approved. See limitation below. |

There is a subtle historical ambiguity worth documenting: at an earlier stage, a CEO initiating voluntary succession was discussed separately from immediate resignation. The latest approved vacancy model supports immediate resignation and automatic succession; this spec therefore treats that as the voluntary path, rather than inventing a second CEO-initiated election in which a non-shareholding CEO can retain office indefinitely while soliciting replacements. If the agent finds an existing product requirement for a separate non-resignation voluntary election, flag it; do not silently add it.

### 15.3 Accepted limitations and trade-offs

- A corporation can remain leaderless indefinitely if shareholders never provide a strict majority for a willing, eligible candidate. Continuous succession and reminders ensure an available recovery path, not a guaranteed outcome. This was explicitly accepted in favor of keeping governance simple and preventing minority takeover. Future targeted inactivity mechanisms can be considered if this actually becomes a widespread issue.
- A majority shareholder can determine the election by themselves. This is a consequence of majority ownership, not an abuse to be prevented by artificial delays. The candidate still must accept, and the ordinary initiation/cooldown gates remain in force.
- A completed result remains valid if the ownership coalition subsequently sells its stake. This is deliberate finality; before the result commits, dynamic voting prevents double-counted shares. The exact historical result is preserved.
- Open ballots can intensify interpersonal conflict or expose allegiances to other shareholders. This is an intentional gameplay choice, not a reason to introduce secret ballots or mandate public exposure of all voting information.
- During vacancy, discretionary executive activity is blocked even if the corporation would benefit from it. Automated activities continue, but no unapproved person can exercise treasury control. Do not circumvent this limitation by granting hidden emergency CEO powers.
- A vacancy can accumulate excluded candidates when offers repeatedly fail, even if one later changes their mind. The approved no-repeat rule avoids spam; an indefinite process might therefore encounter a more difficult deadlock. Do not invent reinstatement or reduced thresholds as part of this release. Surface the trade-off in the plan and revisit if necessary.
- Share offers are not guaranteed to settle because shares and funds are not reserved. The acceptance revalidation is part of the intended trading model.

### 15.4 Source and verification boundary

This specification is based on the CorpBot planning discussions on December 12–13, 2026, including the sequential approvals and later corrections on succession, as well as the earlier project specifications `SPEC.md` and `CORPBOT_INCORPORATION_SPEC.md`. The older baseline mentions 100 founding shares, while the later incorporation specification establishes 1,000 for new corporations and preserves existing totals. The current repository was not inspected or executed while preparing this document. File paths, migration requirements, current behavior and existing lifecycle assumptions must be verified by Grok Build against the checkout. No claim is made that these new features have been implemented or tested yet.

---

## 16. Definition of done

This release succeeds when, in an actual guild, a founder can transfer all their shares through a paid sale or gift and remain CEO; shareholders can use their current holdings to form a majority and authorize a CEO offer; the elected user can accept on the website or Discord and acquire executive authority exactly once; a former CEO loses authority and their wage resets to zero; a CEO can resign immediately into a persistent leaderless state; shareholders can continue voting until a willing successor accepts; and shares can continue trading throughout without duplicated voting power or invalidating completed election results.

Every operation must be guild-scoped, durable across restart, safe against replay and concurrent actions, appropriately disclosed, and integrated with the existing economy and notification system. A pending CEO offer must never coexist with active voting. The ordinary election gate must enforce both cooldown and offer resolution. No inactive shareholder's silence can enable a minority takeover. No corporation acquires an interim CEO simply because its CEO position is empty. No share transfer appoints a CEO. No new governance slash commands are required.

The implementation plan should demonstrate how those outcomes are achieved, identify any genuine blockers in the existing code, and preserve the narrow scope of this release.
