#!/usr/bin/env bash
set -euo pipefail

# Buildkite linux-small has no vp. GitHub Actions already ran setup-vp.
if ! command -v vp >/dev/null 2>&1; then
  curl -fsSL https://vite.plus | bash
  export PATH="${VP_HOME:-$HOME/.local/share/vite-plus}/bin:${HOME}/.vite-plus/bin:${PATH}"
fi

if ! command -v vp >/dev/null 2>&1; then
  echo "vp is not on PATH after install" >&2
  exit 127
fi

vp install --frozen-lockfile
vp run ready
