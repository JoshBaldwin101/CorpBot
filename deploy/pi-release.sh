#!/usr/bin/env bash
set -euo pipefail

root=/opt/corpbot-cd
export PATH="/opt/corpbot/node/bin:$PATH"

ready() {
  curl -fsS --max-time 2 http://127.0.0.1:8787/readyz |
    node -e 'const body = JSON.parse(require("node:fs").readFileSync(0, "utf8")); process.exit(body.ok === true && body.bot === "ready" ? 0 : 1)' 2>/dev/null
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
  ready
  exit 0
fi

release=$(mktemp -d "$root/releases/${revision:0:12}.XXXXXXXX")
switched=false
activate() {
  ln -sfn -- "$1" "$root/current.next"
  mv -Tf -- "$root/current.next" "$root/current"
}
cleanup() {
  local status=$?
  if (( status != 0 )); then
    if [[ $switched == true ]]; then
      echo "Deployment failed. Restoring $previous." >&2
      if ! activate "$previous" || ! sudo -n /usr/bin/systemctl restart corpbot.service; then
        echo "Rollback failed. Inspect corpbot.service on the Pi." >&2
      fi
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
