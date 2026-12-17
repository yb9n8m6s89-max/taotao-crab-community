#!/bin/zsh
set -eu

claude_storage='/Volumes/缓存盘/Claude'
if [[ ! -d "$claude_storage/data/claude/versions" ]]; then
  print -u2 'Claude 的缓存盘不可用，请挂载“缓存盘”后重试。'
  exit 1
fi

# Starting from the home directory uses a separate workspace.
if [[ . -ef "$HOME" ]]; then
  cd '/Volumes/缓存盘/Claude工作区'
fi

export CLAUDE_CONFIG_DIR="$claude_storage/config"
export XDG_DATA_HOME="$claude_storage/data"
export XDG_CACHE_HOME="$claude_storage/cache"
export XDG_STATE_HOME="$claude_storage/state"
export CLAUDE_CODE_TMPDIR="$claude_storage/tmp"
export TMPDIR="$claude_storage/tmp/"

# Custom launchers are preserved by Claude updates; old versions stay on the cache disk.
versions=( "$claude_storage/data/claude/versions/"<->.<->.<->(N.n) )
for (( version_index=${#versions}; version_index > 0; version_index-- )); do
  if [[ -x "${versions[version_index]}" ]]; then
    exec "${versions[version_index]}" "$@"
  fi
done

print -u2 '缓存盘中没有可运行的 Claude CLI 版本。'
exit 1
