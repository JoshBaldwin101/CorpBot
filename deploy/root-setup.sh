#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "On the Pi, run: sudo sh $0" >&2
  exit 1
fi

SRC=/home/josh/corpbot
APP_ROOT=/opt/corpbot
ENV_FILE=/etc/corpbot/corpbot.env
DATA_ROOT=/var/lib/corpbot

if [ ! -x "$SRC/node/bin/node" ] || [ ! -f "$SRC/apps/pi/dist/main.js" ]; then
  echo "Build the app first: sh $SRC/deploy/install-on-pi.sh" >&2
  exit 1
fi

install -d -o josh -g josh "$APP_ROOT" /etc/corpbot "$DATA_ROOT/backups"
rm -rf "$APP_ROOT"
install -d -o josh -g josh "$APP_ROOT"
tar -C "$SRC" -cf - . | tar -C "$APP_ROOT" -xf -
chown -R josh:josh "$APP_ROOT" "$DATA_ROOT"

if [ ! -x "$APP_ROOT/node/bin/node" ]; then
  echo "Node 24 was not installed under $APP_ROOT/node." >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  install -o josh -g josh -m 600 "$APP_ROOT/deploy/corpbot.env.example" "$ENV_FILE"
fi

sed "s#/usr/bin/node#$APP_ROOT/node/bin/node#" "$APP_ROOT/deploy/corpbot.service" > /etc/systemd/system/corpbot.service
systemctl daemon-reload

if grep -q '^DISCORD_BOT_TOKEN=.\+' "$ENV_FILE" && grep -q '^PI_INTERNAL_API_TOKEN=.\+' "$ENV_FILE"; then
  systemctl enable --now corpbot.service
  systemctl --no-pager --lines=20 status corpbot.service || true
else
  systemctl disable corpbot.service >/dev/null 2>&1 || true
  echo "Unit installed. Not started."
  echo "Fill $ENV_FILE on the Pi, then run: sudo systemctl enable --now corpbot.service"
fi
