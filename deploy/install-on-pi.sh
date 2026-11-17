#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"

if [ "$(id -un)" != "josh" ]; then
  echo "Run the build as josh, not $(id -un)." >&2
  exit 1
fi

if [ -x "$ROOT/node/bin/node" ]; then
  NODE_BIN="$ROOT/node/bin/node"
elif ! command -v node >/dev/null 2>&1 || ! node -v | grep -q '^v24\.'; then
  echo "Installing Node 24 under $ROOT/node. The system Node is left alone."
  version=v24.14.1
  case "$(uname -m)" in
    aarch64|arm64) node_arch=arm64 ;;
    x86_64) node_arch=x64 ;;
    armv7l) node_arch=armv7l ;;
    *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
  esac
  tmp=$(mktemp)
  curl -fsSL "https://nodejs.org/dist/${version}/node-${version}-linux-${node_arch}.tar.gz" -o "$tmp"
  mkdir -p "$ROOT/node"
  tar -xzf "$tmp" -C "$ROOT/node" --strip-components=1
  rm -f "$tmp"
  NODE_BIN="$ROOT/node/bin/node"
else
  NODE_BIN=$(command -v node)
fi

if ! "$NODE_BIN" -v | grep -q '^v24\.'; then
  echo "Node 24 is required. Found $("$NODE_BIN" -v)." >&2
  exit 1
fi

export PATH="$(dirname "$NODE_BIN"):$PATH"
corepack enable
corepack prepare pnpm@10.33.0 --activate
pnpm install --frozen-lockfile
pnpm --filter @corpbot/shared build
pnpm --filter @corpbot/pi build

if sudo -n true 2>/dev/null; then
  sudo sh "$ROOT/deploy/root-setup.sh"
else
  echo "Code is built in $ROOT."
  echo "On the Pi, run: sudo sh $ROOT/deploy/root-setup.sh"
fi
