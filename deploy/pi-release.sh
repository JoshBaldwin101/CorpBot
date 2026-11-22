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
activate() {
  ln -sfn -- "$1" "$root/current.next"
  mv -Tf -- "$root/current.next" "$root/current"
}
cleanup() {
  local status=$?
  if (( status != 0 )); then
    if [[ $switched == true && $healthy != true ]]; then
      echo "Deployment failed. Restoring $previous." >&2
      if ! activate "$previous" || ! sudo -n /usr/bin/systemctl restart corpbot.service; then
        echo "Rollback failed. Inspect corpbot.service on the Pi." >&2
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
switched=true
activate "$release"
sudo -n /usr/bin/systemctl restart corpbot.service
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
