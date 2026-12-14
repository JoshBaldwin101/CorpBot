#!/usr/bin/env bash
set -euo pipefail

root=/opt/corpbot-cd
env_file=/etc/corpbot/corpbot.env
export PATH="/opt/corpbot/node/bin:$PATH"

ready() {
  curl -fsS --max-time 2 http://127.0.0.1:8787/readyz |
    node -e 'const body = JSON.parse(require("node:fs").readFileSync(0, "utf8")); process.exit(body.ok === true && body.bot === "ready" ? 0 : 1)' 2>/dev/null
}

register_discord_commands() {
  local app_dir=$1
  if [[ ! -e "$env_file" ]]; then
    echo "Discord command registration failed: $env_file does not exist." >&2
    return 1
  fi
  if [[ ! -r "$env_file" ]]; then
    echo "Discord command registration failed: $env_file is not readable by $(id -un)." >&2
    return 1
  fi
  local mode owner
  mode=$(stat -c %a "$env_file")
  owner=$(stat -c %U "$env_file")
  if [[ "$owner" != "$(id -un)" ]]; then
    echo "Discord command registration failed: $env_file is owned by $owner." >&2
    return 1
  fi
  if [[ "$mode" != "600" && "$mode" != "400" ]]; then
    echo "Discord command registration failed: $env_file mode is $mode; expected 0600." >&2
    return 1
  fi
  echo "Registering global Discord slash commands."
  if (
    cd "$app_dir"
    export CORPBOT_ENV_FILE="$env_file"
    export REGISTER_SCOPE=global
    unset REGISTER_GUILD_ID
    corepack pnpm --filter @corpbot/pi bot:register
  ); then
    return 0
  fi
  echo "Discord command registration failed." >&2
  return 1
}

if [[ ! -L "$root/current" ]]; then
  echo "Run deploy/pi-cd-setup.sh on the Pi first." >&2
  exit 1
fi

revision=$(git rev-parse HEAD)
master=$(git ls-remote --exit-code origin refs/heads/master | cut -f1)
if [[ "$master" != "$revision" ]]; then
  echo "Skipping $revision because master has moved."
  exit 0
fi
previous=$(readlink "$root/current")
if [[ -r "$previous/REVISION" && $(<"$previous/REVISION") == "$revision" ]]; then
  if ! ready; then
    echo "Revision $revision is already deployed, but CorpBot is not ready." >&2
    exit 1
  fi
  if ! register_discord_commands "$previous"; then
    exit 1
  fi
  echo "Revision $revision is already deployed. Discord global commands were synchronized."
  exit 0
fi

release=$(mktemp -d "$root/releases/${revision:0:12}.XXXXXXXX")
switched=false
healthy=false
pre_migration_backup=""
activate() {
  ln -sfn -- "$1" "$root/current.next"
  mv -Tf -- "$root/current.next" "$root/current"
}
cleanup() {
  local status=$?
  if (( status != 0 )); then
    if [[ $switched == true && $healthy != true ]]; then
      previous_generation=0
      if [[ -r "$previous/apps/pi/APP_GENERATION" ]]; then
        previous_generation=$(<"$previous/apps/pi/APP_GENERATION")
      fi
      if floor=$(
        cd "$release"
        export CORPBOT_ENV_FILE="$env_file"
        corepack pnpm --filter @corpbot/pi exec tsx src/cli/compat.ts floor
      ) && [[ "$previous_generation" -ge "$floor" ]]; then
        echo "Deployment failed. Restoring $previous." >&2
        if ! activate "$previous" || ! sudo -n /usr/bin/systemctl restart corpbot.service; then
          echo "Rollback failed. Inspect corpbot.service on the Pi." >&2
        fi
      else
        echo "Not rolling back: previous build generation ${previous_generation} is below database floor or the floor is unreadable." >&2
        echo "The new release stays in place. Automatic database restore is not performed." >&2
        if [[ -n "${pre_migration_backup:-}" ]]; then
          echo "Pre-migration backup: ${pre_migration_backup}" >&2
        fi
        echo "To return to the previous build, stop corpbot.service, restore that backup over the live database, point current at the previous release, and start corpbot.service. Restoring the backup discards every transaction committed after it." >&2
      fi
    elif [[ $healthy == true ]]; then
      echo "Left the healthy release in service." >&2
    fi
  fi
  if [[ $(readlink "$root/current") != "$release" ]]; then
    rm -rf -- "$release"
  fi
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

git archive "$revision" | tar -x -C "$release"
printf '%s\n' "$revision" > "$release/REVISION"
(
  cd "$release"
  corepack pnpm install --frozen-lockfile
  corepack pnpm --filter @corpbot/pi build
  node deploy/sharp-check.mjs
)

master=$(git ls-remote --exit-code origin refs/heads/master | cut -f1)
if [[ "$master" != "$revision" ]]; then
  echo "Skipping $revision because master moved during the build."
  exit 0
fi
if ! (
  cd "$release"
  export CORPBOT_ENV_FILE="$env_file"
  corepack pnpm --filter @corpbot/pi exec tsx src/cli/compat.ts preflight
); then
  echo "Release $revision is not compatible with the current database. Not switching." >&2
  exit 1
fi
db_path=$(
  cd "$release"
  export CORPBOT_ENV_FILE="$env_file"
  corepack pnpm --filter @corpbot/pi exec tsx src/cli/compat.ts path
)
if [[ -f "$db_path" ]]; then
  db_bytes=$(stat -c %s "$db_path")
  free_bytes=$(df -B1 --output=avail "$(dirname "$db_path")" | tail -1 | tr -d ' ')
  if (( free_bytes < db_bytes )); then
    echo "Not enough free disk for a pre-migration backup of $db_path. Not switching." >&2
    exit 1
  fi
fi
echo "Stopping CorpBot before migration."
if ! sudo -n /usr/bin/systemctl stop corpbot.service; then
  echo "Could not stop corpbot.service. Not migrating." >&2
  exit 1
fi
migrate_log=$(mktemp)
if ! (
  cd "$release"
  export CORPBOT_ENV_FILE="$env_file"
  export CORPBOT_REVISION="$revision"
  export CORPBOT_LOG_BACKUP=1
  corepack pnpm --filter @corpbot/pi exec tsx src/cli/migrate.ts
) >"$migrate_log" 2>&1; then
  cat "$migrate_log" >&2
  rm -f "$migrate_log"
  echo "Migration failed. Starting the previous release without switching." >&2
  if ! sudo -n /usr/bin/systemctl start corpbot.service; then
    echo "Could not start the previous release. Inspect corpbot.service on the Pi." >&2
  fi
  exit 1
fi
cat "$migrate_log"
pre_migration_backup=$(sed -n 's/^corpbot-backup //p' "$migrate_log" | tail -1)
rm -f "$migrate_log"
switched=true
activate "$release"
if ! sudo -n /usr/bin/systemctl start corpbot.service; then
  echo "Could not start corpbot.service." >&2
  exit 1
fi
for (( attempt = 1; attempt <= 15; attempt++ )); do
  if ready; then
    healthy=true
    if ! register_discord_commands "$release"; then
      echo "CorpBot $revision is in service, but Discord command registration failed." >&2
      exit 1
    fi
    echo "Deployed CorpBot $revision"
    for old_release in "$root"/releases/*; do
      if [[ "$old_release" != "$previous" && "$old_release" != "$release" ]]; then
        rm -rf -- "$old_release" || echo "Could not prune $old_release." >&2
      fi
    done
    exit 0
  fi
  sleep 2
done
exit 1
