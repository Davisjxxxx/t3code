#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $(id -u) != 0 ]] || { echo 'Run as your normal Ubuntu user, not sudo.'; exit 1; }
export PATH="$HOME/.local/bin:$PATH"
DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ ${1:-} == --install-perplexity ]]; then
  shift
  if ! command -v perplexity >/dev/null; then
    installer=$(mktemp)
    trap 'rm -f -- "$installer"' EXIT
    curl --proto '=https' --proto-redir '=https' -fsSL https://releases.perplexity.ai/install.sh -o "$installer"
    sh "$installer"
  fi
fi
printf '\n===== Perplexity CLI =====\n'
if command -v perplexity >/dev/null; then
  command -v perplexity
  perplexity --version || true
  echo 'Run perplexity, then /login if needed. Use /model and /usage to inspect the account.'
  echo 'For a machine-readable integration capability check, run perplexity computer exec --help.'
else
  echo 'Not installed. Re-run with --install-perplexity to use the official installer.'
fi
printf '\n===== Local Qwen =====\n'
python3 "$DIR/setup.py" "$@"
