#!/usr/bin/env bash
# Builds what a control node runs from this checkout (spec control-install): the panel (scalia-api), its migrate step
# (scalia-migrate), the scalia CLI and its init steps, the migrations and the web build, into <out> for install.sh --panel-dist.
#
#   ./build-panel.sh --out ./panel-dist [--target bun-linux-x64|bun-linux-arm64]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="" TARGET="bun-linux-x64"
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2 ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    *) echo "build-panel.sh: unknown option $1" >&2; exit 1 ;;
  esac
done
[ -n "$OUT" ] || { echo "build-panel.sh: --out is required" >&2; exit 1; }
mkdir -p "$OUT"
bun build --compile --target="$TARGET" "$ROOT/apps/api/src/index.ts" --outfile "$OUT/scalia-api"
bun build --compile --target="$TARGET" "$ROOT/apps/api/src/db/migrate.ts" --outfile "$OUT/scalia-migrate"
bun build --compile --target="$TARGET" "$ROOT/apps/cli/src/main.ts" --outfile "$OUT/scalia"
# scalia init's own steps, run by the CLI from SCALIA_INIT_STEPS_DIR on an installed node (apps/cli/src/init/panel-step.ts).
for step in agent-ca first-admin; do
  bun build --compile --target="$TARGET" "$ROOT/apps/api/src/cli/$step.ts" --outfile "$OUT/scalia-init-$step"
done
rm -rf "$OUT/migrations" "$OUT/web"
cp -R "$ROOT/apps/api/src/db/migrations" "$OUT/migrations"
(cd "$ROOT/apps/web" && bun run build >/dev/null) && cp -R "$ROOT/apps/web/dist" "$OUT/web"
echo "build-panel.sh: $OUT is ready for install.sh --panel-dist"
