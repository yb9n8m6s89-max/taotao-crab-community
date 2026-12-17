#!/bin/zsh
# 使用独立编译缓存和临时 ASCII 路径。
# swiftc 在中文路径下会崩溃，通过链接编译，不把缓存挪回系统盘。
set -euo pipefail
umask 077
ROOT="${0:A:h:h}"
DEFAULT_TMP="$HOME/Library/Application Support/TaotaoCrab-Community/tmp"
CACHE_ROOT="${CD_SPEECH_TMPDIR:-$DEFAULT_TMP}"
mkdir -p "$CACHE_ROOT"
WORK="$(mktemp -d "$CACHE_ROOT/speech-build.XXXXXX")"
LINK_DIR=""
STAGED=""
cleanup() {
  [[ -z "$STAGED" ]] || rm -f -- "$STAGED"
  [[ -z "$LINK_DIR" ]] || rm -rf -- "$LINK_DIR"
  rm -rf -- "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
LINK_DIR="$(mktemp -d /tmp/taotao-speech-build.XXXXXX)"
ln -s "$WORK" "$LINK_DIR/work"
SOURCE="$LINK_DIR/work"
cp "$ROOT/scripts/speech-helper.swift" "$WORK/main.swift"
cp "$ROOT/scripts/SpeechSessionState.swift" "$WORK/SpeechSessionState.swift"
export TMPDIR="$SOURCE"
export CLANG_MODULE_CACHE_PATH="$SOURCE/module-cache"
export SWIFT_MODULECACHE_PATH="$SOURCE/module-cache"
export XDG_CACHE_HOME="$SOURCE"
cd "$LINK_DIR"
swiftc -O -module-cache-path "$SOURCE/module-cache" -target arm64-apple-macos12 "$SOURCE/main.swift" "$SOURCE/SpeechSessionState.swift" -o "$SOURCE/sh-arm64"
swiftc -O -module-cache-path "$SOURCE/module-cache" -target x86_64-apple-macos12 "$SOURCE/main.swift" "$SOURCE/SpeechSessionState.swift" -o "$SOURCE/sh-x64"
lipo -create "$SOURCE/sh-arm64" "$SOURCE/sh-x64" -output "$SOURCE/speech-helper"
mkdir -p "$ROOT/build"
STAGED="$(mktemp "$ROOT/build/.speech-helper.XXXXXX")"
cp "$SOURCE/speech-helper" "$STAGED"
chmod 755 "$STAGED"
mv -f -- "$STAGED" "$ROOT/build/speech-helper"
STAGED=""
echo "speech-helper 编译完成"
