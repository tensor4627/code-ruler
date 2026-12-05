# Source this file in zsh or bash on macOS / Linux:
#   source tools/env.sh

if [ -n "${BASH_SOURCE[0]:-}" ]; then
  _SDD_SCRIPT_PATH="${BASH_SOURCE[0]}"
elif [ -n "${ZSH_VERSION:-}" ]; then
  _SDD_SCRIPT_PATH="${(%):-%x}"
else
  _SDD_SCRIPT_PATH="tools/env.sh"
fi

_SDD_REPO_ROOT="$(cd "$(dirname "$_SDD_SCRIPT_PATH")/.." && pwd)"

if [ -d "$_SDD_REPO_ROOT/.tools/node/bin" ]; then
  export PATH="$_SDD_REPO_ROOT/.tools/node/bin:$PATH"
elif [ -d "$_SDD_REPO_ROOT/.tools/node" ]; then
  export PATH="$_SDD_REPO_ROOT/.tools/node:$PATH"
fi

export pnpm_config_store_dir="$_SDD_REPO_ROOT/.lab/pnpm-store"

if [ "$(uname -s 2>/dev/null || true)" = "Darwin" ]; then
  export COPYFILE_DISABLE=1
fi

dsh() {
  npx --yes '@deepseek-ai/dsh@0.2.2-rc.3' "$@"
}

unset _SDD_SCRIPT_PATH _SDD_REPO_ROOT
