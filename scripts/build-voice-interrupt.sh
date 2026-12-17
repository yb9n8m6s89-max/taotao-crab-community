#!/bin/zsh
# 编译打断整句本机识别 helper（Mac SFSpeechRecognizer，URL 请求，不开麦克风）。
# 与 build-speech.sh 共用临时目录规则。
set -euo pipefail
umask 077
ROOT="${0:A:h:h}"
DEFAULT_TMP="$HOME/Library/Application Support/TaotaoCrab-Community/tmp"
CACHE_ROOT="${CD_SPEECH_TMPDIR:-$DEFAULT_TMP}"
mkdir -p "$CACHE_ROOT"
WORK="$(mktemp -d "$CACHE_ROOT/interrupt-build.XXXXXX")"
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
LINK_DIR="$(mktemp -d /tmp/taotao-interrupt-build.XXXXXX)"
ln -s "$WORK" "$LINK_DIR/work"
SOURCE="$LINK_DIR/work"
cp "$ROOT/scripts/voice-interrupt-mac-asr.swift" "$WORK/main.swift"
export TMPDIR="$SOURCE"
export CLANG_MODULE_CACHE_PATH="$SOURCE/module-cache"
export SWIFT_MODULECACHE_PATH="$SOURCE/module-cache"
export XDG_CACHE_HOME="$SOURCE"
cd "$LINK_DIR"
swiftc -O -module-cache-path "$SOURCE/module-cache" -target arm64-apple-macos12 "$SOURCE/main.swift" -o "$SOURCE/asr-arm64"
swiftc -O -module-cache-path "$SOURCE/module-cache" -target x86_64-apple-macos12 "$SOURCE/main.swift" -o "$SOURCE/asr-x64"
lipo -create "$SOURCE/asr-arm64" "$SOURCE/asr-x64" -output "$SOURCE/voice-interrupt-mac-asr"
mkdir -p "$ROOT/build"
STAGED="$(mktemp "$ROOT/build/.voice-interrupt-mac-asr.XXXXXX")"
cp "$SOURCE/voice-interrupt-mac-asr" "$STAGED"
chmod 755 "$STAGED"
mv -f -- "$STAGED" "$ROOT/build/voice-interrupt-mac-asr"
STAGED=""
echo "voice-interrupt-mac-asr 编译完成"
