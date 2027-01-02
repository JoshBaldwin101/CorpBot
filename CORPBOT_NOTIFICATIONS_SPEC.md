# CorpBot notifications

The ledger is the only source of truth. Discord direct messages and the website are two views of the same `notifications` row.

Notifications are guild-scoped. Informational notifications are one-way. Interactive notifications can be resolved once, from either Discord or the website. A second response does not change the outcome. Read state is independent of resolution.

Delivery is a persistent queue. If the bot is down, outstanding DMs go out when it returns. Transient Discord errors retry with backoff. Permanent failures, such as closed DMs, stop retrying and leave the notification on the website. Every DM, including informational ones, carries a footer reference and a website link so a crash can find a message that was already sent. Resolving a notification bumps `state_revision`. A sent DM whose `rendered_revision` is behind that value is edited to the current outcome, including when the notification is resolved while the DM is still being sent.

Job offers are the first interactive kind. A chief executive sends one with `/corporation offer`. The wage may be zero, matching other wages. The offer expires after seven days. Accepting creates the employment in the same transaction as the resolution. If the offer has already expired, that expiry and the sender's outcome notice are committed, and the accept is rejected. The outcome notice goes to `offered_by_user_id`, not whoever is chief executive later. Self-join stays available. Rescinding an offer is reserved in the schema and not implemented.

## Cargo notifications

Cargo uses the same notification ledger and website/DM delivery rules. Cargo kinds `cargo_update` and `cargo_request` are informational. The complete event matrix, publication rules, and batch plan live in `docs/CARGO-NOTIFICATION-CHECKLIST.md`. `SPEC.md` records the approved cargo notification and public-forum policy.

Existing cargo notices go to the voyage owner. Planned reviewer alerts are Dashboard-only and must not send mass reviewer DMs. A cargo notification, including a reviewer alert, must not create a wallet, balance, employment, or other economic participation. A DM must not create a wallet by itself. Failed DM delivery leaves the website notification in place.
