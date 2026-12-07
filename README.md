# Arc Score

A browser prototype for scoring short video clips without musical training. It has three modes:

- **Revise (`/`, also `/?mode=revise`):** Paint a mood onto a passage of the current score. A model revises just that passage, then you hear the rendered take alongside its predicted mood curve.
- **Procedural editor (`/?mode=procedural`):** Shape an intensity curve, add markers, and paint moods on the timeline. A synthesizer scores the clip using fixed mappings. Loading a video suggests a first draft you can accept or dismiss.
- **Wizard (`/?mode=wizard`):** A fixed soundtrack and mood trajectory serve as the comparison condition. Uploading a video doesn’t change the score.

The HCI question is whether someone can predict what an edit will sound like.

## Run it

Requires Node 20.19+ on the 20.x line, or Node 22.12 or newer.

```sh
pnpm install
pnpm dev     # open the URL printed by Vite
pnpm test    # run the Vitest suite
pnpm build   # type-check and build into dist/
```

The procedural editor works entirely in the browser without credentials. The optional mood lookup and the Revise mode use the local dev server. Use desktop Chrome or Edge; sound starts on the first press of Play.

## Wizard of Oz demo

The participant view at `/?mode=wizard` uses the same fixed soundtrack and mood gradient for every uploaded MP4. It samples video frames for timeline thumbnails and cut marks, but does not create scoring suggestions, call an LLM, or generate notes. The Mood trajectory lane is a read-only reference, and the volume control adjusts only the score.

To install the score, use [FluidSynth](https://www.fluidsynth.org/) and a licensed General MIDI SoundFont:

```sh
pnpm prepare:wizard composition.mid scripts/revise/fixtures/phraseslices_score.txt path/to/general-midi.sf2
pnpm dev
```

This renders the MIDI once into `public/wizard/score.wav` and copies the PhraseSlice score to `public/wizard/score.phraseslice`. You can also place an existing render and its matching PhraseSlice at those paths. If you already have the original Wizard WAV installed, copy `scripts/revise/fixtures/phraseslices_score.txt` to `public/wizard/score.phraseslice` without rerendering. The prepared assets are local and ignored by Git; prepare them **before** building a deployment. Open the printed local URL with `?mode=wizard`, upload an MP4 the browser supports (H.264 is a safe default), and press Play. The video is the clock: both assets start at zero with no retiming or looping. Short clips cut the score off; longer clips continue in silence after the soundtrack ends. Replace the video to restart from zero.

## Paint to revise

Open **`/`** in the Vite dev server. Upload an MP4 or drop it on the empty video panel. Choose a point on the mood wheel and set tension, or use **Pick from trajectory** to copy all three values from the **Mood trajectory** row. To reuse a mood, drag the swatch by its top-right handle into **Mood palette** (or click the handle). The saved swatch keeps the coordinates, name, and prompt; click it to restore them. If you leave **Name (optional)** blank, the app names it after the closest built-in mood. The palette is stored in your browser. To remove a saved swatch, drag it to the trash or click the trash and choose a swatch. Fill in **Prompt (optional)** to attach supplemental musical direction to each paint stroke while the field is filled.

With **Paint mood** selected in the left tool rail (the default), drag across **Mood trajectory** and release to request an edit. Turn the tool off to scrub by dragging instead. A click still seeks, or samples the mood when **Pick from trajectory** is on. The read-only **Live mood** wheel below the video follows the trajectory at the playhead without changing your Paint Mood target. The paint preview color is your target, not the result.

Keep watching or seek while the server revises and renders. When the new take is ready, the audio, mood color, and dashed tension trace switch together at the current video time. The new curve is **predicted from the revised score**, not an audio assessment.

**Show reference** displays the original curve without changing playback. **Cancel** or **Esc** discards a pending edit. **Undo** and **Redo** switch between stored takes without another model call. **Reset to baseline** restores the original score and curve and clears edit history without unloading the video. Replacing the video also starts from the original take.

```sh
# Install the pinned text-to-midi converter first (see scripts/revise/README.md).
# Requires uv; the baseline MIDI and PhraseSlice score are in the repo.
pnpm prepare:revise
cp -n .env.example .env  # set LLM_BASE_URL, LLM_API_KEY, and LLM_MODEL
pnpm dev
```

Use a gateway reachable from your machine. The example `http://127.0.0.1:4000/v1` assumes you already have a gateway running on port 4000; the repo doesn’t start one. It must support the configured model and structured JSON replies. `chatgpt/gpt-6.1-terra` in the example uses `/responses`. By default, one response returns the musical edit and its predicted valence, arousal, and tension (V/A/T). Each phrase block contains parallel instrument parts and mood points at the start and optionally the midpoint. The server computes the offsets and validates the score and mood before rendering. It can ask once to repair an invalid reply.

**Phrase-aware input.** The repository includes `composition_phrases_with_semantic_content.txt` for the baseline MIDI. The editor model sees the phrases touched by the stroke and their immediate neighbors, with current notes, current V/A/T, and original dramatic cues. Only the painted range is writable. Later edits use the selected take’s updated phrase map. For a different baseline, provide a matching `composition_phrases_with_semantic_content.txt` or `composition_phrases.txt` at the repository root. Without a matching file, the first edit starts from timestamped MIDI events. Set `REVISE_PHRASE_CONTEXT=off` in `.env` and restart Vite to compare the event-only prompt.

**Optional audio assessment.** Set `REVISE_MOOD_MODE=assessed` and restart Vite. This uses `ffmpeg` to extract a short WAV excerpt, then sends it to `LLM_ANALYSIS_MODEL` (`openrouter/google/gemini-4-hydrogen` in the example). The analyzer gets the revised score and neighboring mood context, but not the painted target. **Retry analysis** reuses the rendered take.

**Optional durable score editing.** Set `REVISE_BACKEND=durable` and restart Vite (Node 22.19+). This gives Terra a private PhraseSlice draft and lets it fix lint errors in the same goal. Sealed jobs survive a server restart. Each take’s PhraseSlice file contains both its notes and its predicted mood. See [Durable PhraseSlice Revise](docs/durable-revise.md) for setup and verification.

The [bundled PhraseSlice score](scripts/revise/fixtures/phraseslices_score.txt) is the source of the reference curve and hover descriptions. Revise reads its `@trajectory` and `@frame` records directly. The video stays in the browser. Revise doesn’t overwrite the original score or Wizard assets. Takes are session-local; the default score-patch backend doesn’t keep them after restart. See [the design](docs/paint-to-revise.md) and [splice/test instructions](scripts/revise/README.md).

### Revise audit log

The dev server appends JSON Lines to **`.revise/revise.log`**. Legacy revisions record prompts, raw provider responses, MIDI patches, validation, and worker timings. Durable jobs log revision IDs and outcome metrics there and store transcripts and drafts in `.revise/durable-v2/revise.sqlite`. Both paths log HTTP results (including audio byte ranges, not the audio bytes). Browser entries include the painted range and mood, video metadata, playback and timeline actions, Cancel/Retry, and Undo/Redo with the playhead and active take. Only Revise is audited.

```sh
tail -f .revise/revise.log
rg -F '<Log ref shown in the UI>' .revise/revise.log
```

`requestId` links a job to its `llm.request`, `llm.response`, and worker records. Inside `ui.actions` batches, `strokeId` joins a paint gesture to its submission, and `(clientId, seq)` identifies each action. Browser events are buffered during a stroke and retried if delivery fails while the tab is open; a tab crash or offline close can lose unsent events. Earlier actions cannot be reconstructed. The file keeps growing across restarts; archive it manually when needed. It is local, Git-ignored, and not served by Vite. Treat it as private: it contains filenames, musical context, and full model replies, but not media or Authorization headers.

## Using the procedural editor

| Control | What you do |
|---|---|
| Ruler / Video | Click or drag to move the playhead. Thumbnails and detected cuts appear after video analysis. |
| Markers | Pick Accent, Transition, or Silence in the toolbar and click the Markers lane. Drag markers to move them or drag the right edge of a silence to resize it. |
| Points / Draw | Choose a tool in the left rail. Add and move individual points, or draw a freehand curve in the Intensity lane. Dashed lines show the layer thresholds. |
| Paint mood | Pick a mood chip in the toolbar and drag in the Intensity lane. Drag a region’s edge to resize it. Unpainted time uses the project’s default mood (Calm in a new project). |
| More / + Mood | Choose among the moods outside the five toolbar slots or create a custom mood. Drag moods onto slots to rearrange the toolbar. **Find** uses the configured model when available, with a local word-list fallback. |

Double-click or select and press Delete to remove a point, marker, or region. Space plays and pauses. Ctrl+Z / Ctrl+Shift+Z undo and redo timeline edits; Ctrl+wheel zooms. **Save** downloads the project as JSON and **Open** loads it. The project stores the video’s name, not the file; reselect the video after opening. A blank project starts with a 30-second timeline. Loading a video sets the timeline length.

## Procedural music mappings

The instrument and pattern recipes live in [`src/config/mappings.ts`](src/config/mappings.ts); the mood coordinates and custom mood lookup live in [`src/config/moodSpace.ts`](src/config/moodSpace.ts).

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

## How the procedural engine works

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

## Known limitations of the procedural editor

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

- `pnpm test` covers procedural generation, timeline edits, project save/load, mood trajectories, and Revise request and take-history behavior. `pnpm build` checks TypeScript and the production bundle.
- The [headless splice checks](scripts/revise/README.md) cover exact edit duration and preservation of notes outside the selection. Live Revise API smoke tests exercised rendering, a seekable WAV, and a follow-up edit using the revised phrase map.
- These checks do not establish whether listeners hear the intended mood, whether a phrase-aware edit sounds better, or whether people can predict the effect of an edit. Those are listening and user-study questions.
