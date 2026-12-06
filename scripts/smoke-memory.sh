#!/bin/sh
# Smoke test for a built binary: memory written by one process is recalled by another,
# without node_modules. Usage: scripts/smoke-memory.sh <path-to-cogitate>
set -eu
bin="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
fixtures="$(cd "$(dirname "$0")/../test/fixtures/memory" && pwd)"
work="$(mktemp -d)"
COGITATE_HOME="$work/home"
if command -v cygpath >/dev/null 2>&1; then COGITATE_HOME="$(cygpath -w "$COGITATE_HOME")"; fi
export COGITATE_HOME
mkdir -p "$work/project"
cp "$fixtures"/*.cog.md "$work/project/"
cd "$work/project"
"$bin" memory init
"$bin" run ref.cog.md
out="$("$bin" memory explain task.cog.md)"
printf '%s\n' "$out"
printf '%s\n' "$out" | grep -F '[f1] The CSV export reads `user_name`.' >/dev/null
printf '%s\n' "$out" | grep -F 'cites f1' >/dev/null
echo "memory smoke test passed"
