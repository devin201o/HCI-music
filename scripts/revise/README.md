# Local splice proof

This directory contains the MIDI worker, renderer and headless splice proof for [Paint to revise](../../docs/paint-to-revise.md). The feature uses the original `composition.mid` as its starting point and never rewrites the parent MIDI, trajectory, or Wizard render. Run `npm run prepare:revise` from the repository root to prepare the demo's baseline and renderer. This does not require Python.

## Legacy splice proof (optional)

The commands below are for testing the historical Python MIDI worker, not for setting up the demo. From the repository root, use the `text-to-midi/` clone. If it is missing:

```sh
git clone https://github.com/potkolainen/text-to-midi.git text-to-midi
git -C text-to-midi checkout 564a1ca98f11a03743d571487440ce331447cf31
```

Only the headless parser is needed, not the upstream GUI. `inspect_score.py` supplies the agent with editable and read-only notes from the selected parent MIDI; `splice.py --require-change` rejects proposals with no sounding change, before the renderer runs.

```sh
scratch=$(mktemp -d)
uv venv "$scratch/venv"
uv pip install --python "$scratch/venv/bin/python" -r scripts/revise/requirements.txt
py="$scratch/venv/bin/python"
export PYTHONPATH="$PWD/text-to-midi/src" PYTHONDONTWRITEBYTECODE=1
"$py" -m unittest discover -s scripts/revise -v
"$py" scripts/revise/splice.py composition.mid scripts/revise/fixtures/furtive.json "$scratch/furtive.mid"
```

A patch is `{startTick, endTick, tracks: {trackName: body}}`. The writable interval is half-open for attacks. A note ending exactly at `endTick` can be replaced if its attack is inside; an attack there belongs to the next passage. Crossing notes reserve their sounding time on their own track, regardless of pitch. Non-note events stay at their original ticks; track-end markers are retained unless a new note extends that track. Nothing retimes or rewrites unaffected notes through compact notation.

The body accepts notes, chords, rests, velocities 1–127 and adjacent ties from the [format reference](../../TEXT_TO_MIDI_FORMAT.md). No headers, directives, comments, dangling ties or implicit padding. Duration is checked on the token cursor so trailing rests count even when there is no MIDI event for them. The splice uses the file's PPQ, not a seconds conversion. Grid snapping and clamping to the video and reference belong to the later request layer.

## Compare at matched gain

The fixture changes the pizzicato to clipped chromatic steps with conspicuous gaps, and shortens and softens the clarinet replies. It keeps the late brass stabs and the clarinet entrance at 263 s. The all-track identity fixture is a byte-identical splice of the same passage.

Render **both** takes, using the same bank, renderer, 0.8 gain and 2 s release tail. Do not substitute the existing Wizard WAV for the matched baseline: it was normalized on export.

```sh
repo=$PWD
mkdir "$scratch/renderer"
printf '{"name":"revise-listening-test","private":true}\n' > "$scratch/renderer/package.json"
npm --prefix "$scratch/renderer" install --save-exact spessasynth_core@4.4.15 generaluser@1.47.1
cp scripts/revise/render-take.mjs "$scratch/renderer/"
node "$scratch/renderer/render-take.mjs" "$repo/composition.mid" "$scratch/baseline.wav"
node "$scratch/renderer/render-take.mjs" "$scratch/furtive.mid" "$scratch/furtive.wav"
for take in baseline furtive; do
  ffmpeg -v error -n -ss 247 -i "$scratch/$take.wav" -t 22 "$scratch/$take-247-269.wav"
done
printf 'A/B clips in %s\n' "$scratch"
```

In the clips, the edit starts at **0:03**, and the 263 s boundary is at **0:16**. Listen at the same playback volume. Does the new take feel more furtive before the hit without weakening the hit? The automated tests prove MIDI locality, not that perceptual judgment.
