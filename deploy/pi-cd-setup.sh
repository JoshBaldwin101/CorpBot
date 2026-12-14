#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this on the Pi with sudo." >&2
  exit 1
fi

root=/opt/corpbot-cd
if [ ! -x /opt/corpbot/node/bin/node ] || [ ! -f /opt/corpbot/apps/pi/dist/main.js ]; then
  echo "The existing CorpBot install under /opt/corpbot is required." >&2
  exit 1
fi

install -d -o josh -g josh -m 0755 "$root" "$root/releases"
if [ ! -L "$root/current" ]; then
  ln -s /opt/corpbot "$root/current"
fi

rule=$(mktemp)
trap 'rm -f "$rule"' EXIT
printf '%s\n' 'josh ALL=(root) NOPASSWD: /usr/bin/systemctl start corpbot.service, /usr/bin/systemctl stop corpbot.service, /usr/bin/systemctl restart corpbot.service' > "$rule"
visudo -cf "$rule"
install -m 0440 "$rule" /etc/sudoers.d/corpbot-cd

install -d /etc/systemd/system/corpbot.service.d
cat > /etc/systemd/system/corpbot.service.d/10-cd.conf <<'UNIT'
[Service]
WorkingDirectory=/opt/corpbot-cd/current
ExecStart=
ExecStart=/opt/corpbot/node/bin/node /opt/corpbot-cd/current/apps/pi/dist/main.js
UNIT
systemctl daemon-reload
