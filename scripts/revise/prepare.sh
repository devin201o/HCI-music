#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -d .revise/baseline ]]; then
  echo "Revise baseline is already prepared. To rebuild it, stop the server and remove .revise/baseline."
  exit 0
fi
mkdir -p .revise/renderer
printf '{"name":"arc-revise-renderer","private":true}\n' > .revise/renderer/package.json
npm --prefix .revise/renderer install --save-exact spessasynth_core@4.4.15 generaluser@1.47.1
cp scripts/revise/render-take.mjs .revise/renderer/
out=$(mktemp -d .revise/baseline.XXXXXX)
trap 'rm -rf "$out"' EXIT
cp composition.mid "$out/score.mid"
node .revise/renderer/render-take.mjs "$out/score.mid" "$out/score.wav"
[[ ! -e .revise/baseline ]] && mv "$out" .revise/baseline
echo "Revise assets ready. Open / on the dev server."
