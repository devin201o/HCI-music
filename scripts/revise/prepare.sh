#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ ! -f text-to-midi/src/text_to_midi/parser.py ]]; then
  echo "Install the text-to-midi clone first (see scripts/revise/README.md)." >&2
  exit 1
fi
if [[ -d .revise/baseline ]]; then
  echo "Revise baseline is already prepared. To rebuild it, stop the server and remove .revise/baseline."
  exit 0
fi
mkdir -p .revise/renderer
uv venv --allow-existing .revise/venv
uv pip install --python .revise/venv/bin/python -r scripts/revise/requirements.txt
printf '{"name":"arc-revise-renderer","private":true}\n' > .revise/renderer/package.json
pnpm --dir .revise/renderer add -E spessasynth_core@4.4.15 generaluser@1.47.1
cp scripts/revise/render-take.mjs .revise/renderer/
out=$(mktemp -d .revise/baseline.XXXXXX)
trap 'rm -rf "$out"' EXIT
cp composition.mid "$out/score.mid"
cp trajectory.json "$out/trajectory.json"
node .revise/renderer/render-take.mjs "$out/score.mid" "$out/score.wav"
mv -T "$out" .revise/baseline
echo "Revise assets ready. Open /?mode=revise on the dev server."
