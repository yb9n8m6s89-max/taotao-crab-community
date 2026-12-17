#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
output=${CD_PHONE_HELPER_OUTPUT:-"$root/build/phone-file-helper"}
case "$output" in /*) ;; *) echo 'helper output must be an absolute path' >&2; exit 1;; esac
mkdir -p "$(dirname "$output")"
temporary="$output.tmp.$$"
trap 'rm -f "$temporary"' EXIT HUP INT TERM
cc -std=c11 -D_DARWIN_C_SOURCE -O2 -Wall -Wextra -Werror "$root/scripts/phone-file-helper.c" -o "$temporary"
chmod 755 "$temporary"
mv "$temporary" "$output"
