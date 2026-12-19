#!/bin/sh
# Fails when the committed build output in hooks/lib differs from what the
# sources in src produce: installing the plugin runs no build step.
set -eu
cd "$(dirname "$0")/.."
bun run build > /dev/null
if [ -n "$(git status --porcelain -- hooks/lib)" ]; then
  echo "Error: hooks/lib is out of date with src; run 'bun run build' and commit the result." >&2
  git status --short -- hooks/lib >&2
  exit 1
fi
echo "hooks/lib matches src."
