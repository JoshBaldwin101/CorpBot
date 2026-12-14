# Governance rollout

Governance stays off until `GOVERNANCE_ENABLED=true`. Only a build with `APP_GENERATION` 2 (`apps/pi/APP_GENERATION`) can run a database after activation. Builds before the nullable-CEO migration are generation 0 and are refused once migration 0013 raises the floor to 1.

## Before the destructive migration

`deploy/pi-release.sh` stops CorpBot, runs the new release's migrations, and only then switches the `current` symlink. A failed migration starts the previous release again and leaves the database unchanged. The 30 second readiness check happens after migration, so a slow content digest does not by itself fail the health check.

Run `pnpm --filter @corpbot/pi db:verify-bench <copy-of-production.sqlite>` before the first deploy that applies migration 0013 and record the elapsed time. That time is how long the site is down while the service is stopped. The release also refuses to stop the service when the disk does not have room for a full backup copy. Do not weaken the content check to row counts.

This workspace has no production database copy. Repeat the bench on a copy of production before that deploy.

## App rollback versus database restore

App rollback switches the `current` symlink to the previous release. `deploy/pi-release.sh` does that only when the previous build's generation is at least `app_meta.min_app_generation`. If the floor cannot be read, it does not roll back.

Database restore replaces the database file from a backup and discards every transaction committed after that backup. It is manual:

1. Stop `corpbot.service`.
2. Note the backup timestamp.
3. Run `pnpm --filter @corpbot/pi exec tsx src/cli/compat.ts since <backup.sqlite>` and record the ledger rows, share offers, succession processes, CEO changes, and notifications that exist only in the live database.
4. Restore the backup.
5. Deploy a build whose generation meets the restored floor.
6. Expect Discord buttons for lost notification ids to answer that the notification is not found.

Prefer a forward fix.

`db:compat release-activation` lowers the floor from 2 only when no share offers, succession processes, CEO changes, or vacant corporations exist.

## Operational pause

Set `GOVERNANCE_ENABLED` back to false after activation. This is an incident kill switch, not a gameplay rule. Resignation, voting, share offers, and accepting or declining offers are unavailable. Deadlines keep running, so a CEO offer can expire and, during a vacancy, that candidate is excluded even though acceptance was unavailable. Run `db:compat floor` and inspect pending offers before pausing. Keep the pause short. After re-enabling, affected people start again; nothing is compensated.

## Guild departure

A chief executive, candidate, or shareholder who leaves the Discord server is not removed automatically. Live Discord lookups still apply when someone votes, creates or accepts a share offer, starts a succession, or accepts a CEO offer.
