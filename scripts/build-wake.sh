#!/bin/zsh
set -euo pipefail
umask 077
ROOT="${0:A:h:h}"
TARGET="${1:-$ROOT/build/wake-capture}"
[[ "$TARGET" == /* ]] || { print -u2 'wake build output must be absolute'; exit 1; }
[[ ! -e "$TARGET" ]] || { print -u2 'wake output already exists; preserve it and choose a new target'; exit 1; }
DEFAULT_TMP="$HOME/Library/Application Support/TaotaoCrab-Community/tmp"
CACHE_ROOT="${CD_WAKE_TMPDIR:-$DEFAULT_TMP}"
mkdir -p "$CACHE_ROOT"
WORK="$(mktemp -d "$CACHE_ROOT/wake-build.XXXXXX")"
LINK="$(mktemp -d /tmp/taotao-wake-build.XXXXXX)"
cleanup() { rm -rf -- "$LINK"; rm -rf -- "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
ln -s "$WORK" "$LINK/work"
cp "$ROOT/scripts/wake-capture.swift" "$WORK/main.swift"
export TMPDIR="$LINK/work"
export CLANG_MODULE_CACHE_PATH="$LINK/work/module-cache"
export SWIFT_MODULECACHE_PATH="$LINK/work/module-cache"
export XDG_CACHE_HOME="$LINK/work"
cd "$LINK"
/usr/bin/swiftc -O -module-cache-path "$LINK/work/module-cache" -target arm64-apple-macos12 "$LINK/work/main.swift" -o "$LINK/work/wake-capture"
/usr/bin/codesign --force --sign - "$LINK/work/wake-capture"
mkdir -p "${TARGET:h}"
cp -n "$WORK/wake-capture" "$TARGET"
chmod 755 "$TARGET"
"$TARGET" --version
