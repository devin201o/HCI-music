# Paint to revise

**One stroke asks for one musical revision. Until the replacement can actually play, the previous take remains the score.**

Keep the current fixed-score Wizard as a control. Build the experiment behind a separate `?mode=revise`, using the same video clock, upload, thumbnails, cut marks, and reference gradient. Start with Paint Mood only. No new chat box, intensity editor, automatic reanalysis, or agent per instrument.

## The interaction

1. Choose a mood on the existing wheel. Drag across time. Show the range and target immediately; make no network calls during the drag. Keep the imported gradient visible as the reference; outline or label the requested mood separately, including tension even when the wheel color is unchanged.
2. On pointer-up, submit one edit. A click, Escape, lost gesture, or `pointercancel` submits nothing. Don't reuse the existing drag helper unchanged: it currently treats `pointercancel` as pointer-up. Normalize backward drags, clamp to the intersection of video, reference, and score, and snap the displayed endpoints to the same musical grid used by the server (sixteenth notes for v1).
3. Label the painted range **Revising…**, then **Rendering…**. Keep the old take playable and seekable. Allow one pending stroke per session; don't queue guesses about which score the second stroke meant. Cancel discards the pending intent. Failure leaves the old take intact and offers Retry.
4. When the new audio is loaded and seekable, switch at the current video time without restarting the picture. Commit the painted overlay, score revision, and selected audio take together. Undo/redo selects a stored take, including its overlay: no model call, no rerender. The original reference JSON never changes.

## The edit contract

The browser sends intent, not a prompt: `{requestId, sessionId, baseRevision, startTick, endTick, target: {v,a,t}}`. The server owns the score and timing. Same request ID means same job, even if the browser retries. A result can activate only if its base revision and session still match. Undo, cancellation, replacing the video, and late responses must never bring back an obsolete take. Starting with a different video starts a fresh edit session on the original score.

- **Clock:** use integer MIDI ticks and a half-open interval `[startTick, endTick)`. This score is 120 BPM at 480 PPQ: 960 ticks/s. The reference ends at 407 s, the MIDI at 407.75 s; do not stretch either to make them match. Explicit rests advance a track's cursor even if the file writer drops them at track end.
- **Input to the agent:** the writable interval, target mood, current music there, one or two bars of read-only context on either side, track identities, and existing reference descriptions or hits. Give musical direction, not a prescription to make all five tracks louder. No raw video or filesystem access is necessary.
- **Output:** a structured patch containing existing track IDs and compact text-to-MIDI **bodies only** for the selected span. Unlisted tracks stay untouched. Reject unknown tracks, header/tempo/program changes, bad tokens, out-of-range pitches, and bodies whose durations don't sum to the exact requested length. Never silently pad or truncate a model response to make it fit. A bounded repair attempt can use the validation error.
- **Boundaries:** the model can replace notes wholly contained in the span. Notes crossing either edge remain whole and read-only; reserve their occupied times on those tracks (rests in the replacement body). An attack at `endTick` belongs to the following passage. Preserve conductor data, track setup, and absolute times of all unaffected events; don't round-trip untouched music through a lossy MIDI-to-text converter.
- **Rendering:** apply the patch to a copy of the parent revision; render the complete candidate with the same pinned renderer, GM bank, gain and release settings as the baseline. Store artifacts under revision-specific paths. Do not overwrite `public/wizard/score.wav`. Full rendering keeps note tails natural; the invariant is unchanged **symbolic events** outside the window, not byte-identical audio across a reverb tail. Don't normalize each take independently or an edit can change loudness everywhere.

## Build in this order; stop at each proof

Steps 1–3 are implemented in the Vite dev server and `?mode=revise`. The Chromium integration check used a local model stub and the real splice and audio renderer. A subsequent live `gpt-6.1-terra` request through the local provider also produced a validated, seekable take. Jobs and take history are session-local; durable storage is not implemented. [`scripts/revise/`](../scripts/revise/README.md) includes the worker, fixtures and matched-gain A/B recipe.

| Step | Deliverable | Must pass before proceeding |
| --- | --- | --- |
| 1. Prove the splice | A headless `base score + interval + patch → new MIDI` test using the real five tracks. | Compiling today's `composition.txt` with the cloned converter already reproduces `composition.mid` byte for byte (verified). Make that a fixture. Test an identity patch, one real change, crossing notes, leading/trailing silence, and rejection of a one-tick overflow. |
| 2. Prove the interaction | Paint, loading state, audio handoff, and undo using two genuinely different **pre-rendered** takes for one known passage. No model or fake success. | Exactly one submission on release; cancellation submits or applies nothing as appropriate. Seek during rendering. Success preserves playhead/paused state. Failure, stale completion, and undo leave the right take playing. Original Wizard and editor still work. |
| 3. Substitute the agent | Replace the fixture provider with a server-side edit job. Validate first, render second, publish only complete artifacts. | Same UI and patch contract. Forced invalid output, missing credentials, render failure, and duplicate submission never corrupt the current take. Record validation and render times separately from model latency. |
| 4. Earn persistence | If jobs must survive restart, put this same job behind Pi Durable with SQLite. Keep large audio files outside the job log. | A restart after proposal or render resumes from a checkpoint; a completed request returns its existing revision. Commit intent/result around external work, never run the model or renderer inside a transaction. No subagents needed. |

**First listening test:** Paint **250–263 s** “more furtive, not louder.” This is `[240000, 252480)` ticks. In the actual MIDI a brass chord starts at tick 252240 and rings across the right boundary; a clarinet note attacks exactly at 252480. Both must survive. Compare A/B from a few seconds before the selection through the following hit, at the same volume. Can a listener hear the change before the hit? Does the hit still land on the same frame? Can one Undo restore the original? That's the first release criterion.
