# Arc Score

A browser prototype for scoring a short video clip without musical training.
You shape an **intensity curve**, drop **markers** and paint **mood regions**
on a timeline; layered, synthesized music follows through fixed mappings. When
a video is loaded the tool also proposes a first draft, which you accept or
dismiss piece by piece.

Built for an HCI project: the thing being tested is whether someone can
predict what an edit will sound like. Audio quality is deliberately basic.

## Run it

Requires Node 20 or newer.

```
npm install
npm run dev        # then open the printed http://localhost:5173 address
npm test           # unit tests for the pure logic (Vitest)
npm run build      # type-check and production build into dist/
```

The procedural editor works entirely in the browser without credentials. The optional mood lookup and the Revise mode use the local dev server. Use desktop Chrome or Edge; sound starts on the first press of Play.

## Wizard of Oz demo

The participant view at `/?mode=wizard` uses the same fixed soundtrack and mood gradient for every uploaded MP4. It samples video frames for timeline thumbnails and cut marks, but does not create scoring suggestions, call an LLM, or generate notes. The intensity lane is a read-only reference, and the volume control adjusts only the score.

To install the score, use [FluidSynth](https://www.fluidsynth.org/) and a licensed General MIDI SoundFont:

```sh
pnpm prepare:wizard path/to/score.mid path/to/trajectory.json path/to/general-midi.sf2
pnpm dev
```

This renders the MIDI once into `public/wizard/score.wav` and copies the trajectory to `public/wizard/trajectory.json`. To use an existing render, place the WAV and JSON at those paths instead. These assets are local and ignored by Git; prepare them **before** building a deployment. Open the printed local URL with `?mode=wizard`, upload an MP4 the browser supports (H.264 is a safe default), and press Play. The video is the clock: both assets start at zero with no retiming or looping. Short clips cut the score off; longer clips continue in silence after the soundtrack ends. Replace the video to restart from zero.

## Paint to revise

Open **`/?mode=revise`** in the Vite dev server. Upload an MP4, choose a point on the mood wheel and set its tension, or click **Pick from trajectory** to copy all three values from a point on the **Mood trajectory** row. Drag across the **Paint Mood** row and release. The agent edits that span of the **current** score. You can keep watching or seek during revision and rendering; the take switches at the current video time when the new audio is ready. The editor returns the musical patch and a **predicted mood** curve in one response. The new color and dashed tension trace switch with the audio; the prediction comes from the revised score, not from listening to the render. **Show reference** compares the original without changing playback. **Cancel** or **Esc** discards a pending edit. **Undo** and **Redo** switch between stored takes without another model call. **Reset to baseline** restores the original audio and mood curve and clears edit history without unloading the video. Replacing the video also starts from the original take.

```sh
# Requires Node, pnpm, uv, ffmpeg, composition.mid and trajectory.json.
# If text-to-midi/ is absent, see scripts/revise/README.md for the pinned converter.
pnpm prepare:revise
cp -n .env.example .env  # configure the gateway and API key
pnpm dev
```

The dev server sends the target, symbolic score, and parent mood curve to `chatgpt/gpt-6.1-terra`. The model writes the score one phrase at a time, pairing parallel instrument parts with V/A/T points at the phrase start and optionally its midpoint. The server calculates offsets from the phrase durations, validates every part and the mood curve before rendering, and can ask once to repair an invalid reply. If `composition_phrases_with_semantic_content.txt` (preferred) or `composition_phrases.txt` matches the original MIDI, Terra also reads the intersecting phrases and their immediate neighbors. Each block groups the current take’s notes and V/A/T with original dramatic cues. Duplicate descriptions from `trajectory.json` appear only once, with their timestamps. Later edits use that take’s updated phrase map. Missing or mismatched input falls back to timestamped MIDI events; set `REVISE_PHRASE_CONTEXT=off` in `.env` and restart to compare that prompt explicitly. To use the previous two-call flow, set `REVISE_MOOD_MODE=assessed` in `.env` and restart Vite. In that mode, `openrouter/google/gemini-4-hydrogen` hears the rendered excerpt without seeing the target, and **Retry analysis** can reuse that render. The video stays in the browser. The original score and Wizard assets are never overwritten. Revise takes are local to the current video session and don't survive a server restart. See [the design](docs/paint-to-revise.md) and [splice/test instructions](scripts/revise/README.md).

### Revise audit log

The dev server appends JSON Lines to **`.revise/revise.log`**. Each revision records the full prompt and raw provider response for both attempts, the proposed MIDI patch, worker output and validation errors, render timings, and HTTP results (including audio byte ranges, not the audio bytes). Browser entries include the painted range and mood, video metadata, playback and timeline actions, Cancel/Retry, and Undo/Redo with the playhead and active take. Only Revise is audited.

```sh
tail -f .revise/revise.log
rg -F '<Log ref shown in the UI>' .revise/revise.log
```

`requestId` links a job to its `llm.request`, `llm.response`, and worker records. Inside `ui.actions` batches, `strokeId` joins a paint gesture to its submission, and `(clientId, seq)` identifies each action. Browser events are buffered during a stroke and retried if delivery fails while the tab is open; a tab crash or offline close can lose unsent events. Earlier actions cannot be reconstructed. The file keeps growing across restarts; archive it manually when needed. It is local, Git-ignored, and not served by Vite. Treat it as private: it contains filenames, musical context, and full model replies, but not media or Authorization headers.

## Using it

| Lane | What you do |
|---|---|
| Ruler / Video | Click or drag to move the playhead. Thumbnails and detected cuts appear once a video has been analysed. |
| Markers | Pick Accent, Transition or Silence in the toolbar, click to add, drag to move, drag the right edge of a silence to change its length. |
| Intensity | **Points** tool: click to add a point, drag to move. **Draw** tool: drag freehand; the stroke is simplified into points. Dashed lines show where each layer joins in. |
| Mood | Pick a mood in the toolbar and drag to paint. Drag a region's edge to resize. Unpainted time is Calm. |
| Segments | The timeline splits at transition markers and mood edges. Each segment has a lock, a **vary** button (new notes, same curve and mood) and arrows to flip between its last 5 variations. |
| Layers | Read-only picture of what will play: one block per bar (brighter = louder), ticks = individual notes. `M` mutes a layer. The dot lights up with the layer's actual output. |

Double-click or select and press Delete to remove a point, marker or region.
Space plays and pauses. Ctrl+Z / Ctrl+Shift+Z undo and redo every timeline
edit. Ctrl+wheel (or the slider) zooms. **Save** downloads the project as
JSON; **Open** loads one. The video file is not stored in the project, only
its name, so you re-select it after opening.

With no video the timeline is blank, 30 s by default; change **Length** in the
transport bar.

## The mappings

All of these live in one file, [`src/config/mappings.ts`](src/config/mappings.ts).

### Intensity (0 to 1)

| Layer | Plays from | 
|---|---|
| Pads | 0.0 |
| Bass | 0.2 |
| Melody | 0.4 |
| Rhythm | 0.6 |
| Details | 0.8 |

- A layer fades in over the first 0.06 of intensity above its threshold, so
  nothing cuts in or out. Intensity exactly 0 is silence.
- Above the threshold, higher intensity means **more notes and more volume**
  in that layer. Volume follows the curve continuously; the choice of notes
  uses the curve's average over each bar.
- Raising the curve only ever *adds* notes to what was already playing, and
  lowering it only removes them. It never reshuffles the pattern.

### Mood

Open **+ Mood** to place a word or scene, or drag on the color wheel. Valence increases to the right and arousal increases upwards. Hue marks direction; saturation increases from a neutral center to the strongest mood in that direction. The coordinate sliders also work with the keyboard. Tension (settled → unsettled) is a separate control, not brightness. The wheel does not change the timeline intensity curve.

| Mood | Scale | Feel | Sound |
|---|---|---|---|
| Calm | C major pentatonic | sparse, long notes, chords change every 2 bars | soft sine and triangle, slow attack |
| Uneasy | D phrygian | sparse, off the beat, semitone and tritone movement | detuned and FM tones with vibrato |
| Tense | E harmonic minor | driving eighth-note bass ostinato, four-on-the-floor kick, sixteenth hats | filtered saw and square, short notes |
| Triumphant | D major | bold, on the beat, rising melody, march snare | bright saws, brass-like |
| Sad | A natural minor | slow, descending melody, long notes, almost no drums | dark filtered triangle |

Mood changes scale, chords, timbre and pattern. It never changes tempo; there
is one global tempo (60 to 180 bpm, default 110).

### Mood reference

Choose **Mood reference** in the top bar to paste trajectory JSON or try the included cartoon example. The import expects `duration_seconds` and a `keyframes` array with increasing `time_seconds`, `valence`, `arousal`, and `tension`. The reference uses wheel colors as the Intensity lane background, a dashed tension line near the bottom, and dots for keyframes with uncertain axes. Hover in the lane for frame details. It is saved with the project but never changes the generated music. Without a video, importing a longer reference extends the timeline; with video, timestamps stay aligned to the clip without rescaling.

### Markers

| Marker | Effect |
|---|---|
| Accent | Low boom plus a stab of the current chord, at exactly the marker time. |
| Transition | Noise riser over the 4 beats before the marker and a snare fill in the last beat, ending at the marker. Also starts a new segment. |
| Silence | All five layers duck to silence for the marker's length (fast fade out, slower fade in). Accents still sound through a silence. |

## How it works

```
src/config/mappings.ts     every tunable mapping
src/engine/generate.ts     generateBar(barIndex, seed, intensity, mood) -> notes   (pure)
src/engine/resolve.ts      where bars fall, each bar's inputs, events in a time window   (pure)
src/engine/levels.ts       intensity -> layer on/off, density, volume   (pure)
src/model/                 document types, curve maths, edits, segments, locks, save/load   (pure)
src/analysis/draft.ts      frame differences -> suggested cuts and curve   (pure)
src/analysis/frameSampler.ts   reads low-res frames from the video
src/audio/                 Tone.js instruments and the scheduler
src/state/                 store and undo history
src/ui/                    React components; the timeline lanes are SVG
```

**The engine is a pure function.** Every random choice is a hash of
`(seed, bar, layer, step)`; there is no random-number stream that one bar
could advance and so disturb another. Same inputs, same notes, always. That
is what makes scrubbing, locking and local edits behave.

**Bars restart at every segment boundary.** A new mood or a transition
therefore takes effect exactly at its marker, on a downbeat, and the bar
before it is simply cut short. Bar lines are drawn faintly on the timeline.

**Segments keep their identity.** A segment is identified by the boundary
that starts it (a transition marker or a mood-region edge), and its seed is
stored under that key. Adding, moving or deleting a boundary somewhere else
leaves every other segment's seed, and so its notes, untouched.

**Locking** pins the curve at both edges of the segment and then rejects any
edit that would change that segment: its curve, markers, mood, seed or
boundaries. Since the music is a pure function of those, frozen controls
means frozen music. Locked segments are hatched.

**The video is the master clock.** There is no audio transport. Every 25 ms
the scheduler reads the video's current time (or a free-running clock when
there is no video), asks the engine what should sound in the next 150 ms, and
commits only that. So an edit made during playback is heard within about
150 ms, and a seek just resets the cursor. If playback starts in the middle
of a held note or a riser, the remainder is played.

**The auto-draft never edits the project.** Frames are sampled at 4 per
second (at most 600) at 64x36 pixels and compared in brightness. A difference
far above its surroundings is a cut and becomes a suggested transition
("cut detected"). The remaining differences, smoothed over 1.5 s and reduced
to 8 to 12 points, become a suggested curve ("motion spike", "motion lull",
"motion building", "motion easing"). Suggestions are drawn dashed with their
reason and a tick/cross each; **Accept all** replaces the curve (outside
locked segments) and adds the markers as a single undo step.

## Known limitations

- **Note choice is per bar.** Volume follows the curve continuously, but
  which notes play is decided once per bar from the curve's average over that
  bar. A sharp spike narrower than a bar changes loudness more than it changes
  the pattern. At 110 bpm a bar is 2.2 s.
- **Tempo is global and re-times everything**, including locked segments.
  Locks freeze notes relative to the bar grid, not against a tempo change.
- **Moving a segment's start re-times that segment**, because its bars are
  counted from its start. Its notes stay the same; they shift with the boundary.
- **A segment's last bar is cut short** at the boundary, which can clip a
  phrase. Held notes stop at the boundary; their release tails overlap the
  next mood briefly.
- **Different moods are in different keys**, so a mood change is also a key
  change. There is no modulation or voice-leading between them.
- **Sync is by following, not sample-locking.** Audio tracks the video clock
  with a smoothed offset and re-syncs on any jump over 150 ms. Playback speed
  other than 1x is not supported. A stalling video (buffering) causes a re-sync.
- **Timers are throttled in background tabs**, so music will stutter if the
  tab is not visible.
- **Frame analysis is slow on long clips** (it seeks the video once per
  sample) and depends on the browser being able to decode the file. Cut
  detection only finds hard cuts; dissolves and fades are read as motion.
  "Motion" is brightness change, so a flashing light counts as motion.
- **Undo covers timeline edits only.** Tempo, volume and mutes are saved with
  the project but are not undo steps. Loading a video sets the timeline length
  and clears the undo history.
- **Not built for:** mobile layouts, exporting audio or video, object tracking,
  leitmotifs, camera or gesture input.

## What has and has not been verified

Checked by automated tests (`npm test`, 53 tests): determinism, bar
independence, add-only density, layer thresholds, scale membership per mood,
the moods differing in rhythm and pitch content, locality of curve edits,
variations affecting one segment only, segment identity, every lock rule,
curve simplification, cut detection on synthetic data, save/load round trip,
undo/redo.

Checked by hand in Chrome on the dev server, reading signal meters rather
than listening: all five layers produce signal at the right intensities;
accents fire at the marker time; the riser ramps into a transition; a silence
marker takes the music bus to zero and back; an edit during playback changes
the output within a second; with a video loaded the audio follows the video
clock, and a seek during playback causes exactly one re-sync with a few
milliseconds of offset afterwards; the auto-draft found the three hard cuts
in a generated 20 s test clip and proposed nine curve points.

**Not verified:**

- **How it sounds.** Nobody has listened to this. Whether the five moods are
  clearly distinguishable by ear, whether the mix is balanced, and whether
  anything clicks, distorts or is unpleasant is untested. Expect to tune
  levels and timbres in `mappings.ts`.
- **Audible sync.** The measured offset is small, but it has not been judged
  by ear against picture, and the output device's own latency is not
  compensated.
- **Real footage.** The auto-draft has only been run on a synthetic clip with
  clean cuts. Thresholds in `src/analysis/draft.ts` will likely need tuning.
- **Other browsers.** Only Chrome on Windows was used. Firefox and Safari are
  untested.
- **The central claim.** Whether a non-musician can predict an edit after a
  few minutes is the experiment, not something this build establishes.
