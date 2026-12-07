# Agentic Edit: One-File Design

**Status:** This records the intended design and the mismatch in the current Durable Revise implementation. It does not change runtime behavior.

## Owner intent

> My intent has *always* been to have *all* information in the .txt both notes and vat.

Each take’s `phraseslices_score.txt` is the authoritative source for **both the musical notes and that take’s current valence, arousal, and tension (V/A/T)**. The file can be virtual and its text can live in SQLite. What matters is that the exact text is self-contained: reading the selected take’s file is sufficient to recover its notes and full current mood trajectory. The agent should not need a second editable field or earlier conversation turns to know the current V/A/T.

## File and tool decisions

| Virtual filename | Role | Agent access |
| --- | --- | --- |
| `phraseslices_score.txt` | Current draft: notes and complete current V/A/T, starting from the selected take. | `read` and `edit` |
| `phraseslices_score.original.txt` | Immutable baseline: original notes, cues, and V/A/T. Optional context for the agent and the source for **Show reference**. | `read` only |

**`read` requires an explicit filename. There is no default.** It accepts the two named files, not arbitrary paths. No separate `read_reference` or `ls` tool is needed. The original is optional context, not a dependency of the revised take: the sealed current file must be sufficient to render the notes and draw the full current mood curve even without the original.

**Old takes are out of scope.** No migration or backwards compatibility for existing takes is required.

## What was actually implemented

- [`scoreTools.ts`](src/server/durable/scoreTools.ts) stores note edits in `Job.text` and revised mood anchors in a separate `Job.prediction` field. `read` prints the original `@frame` records in the file excerpt and a separate `Prediction:` summary above it. `edit` takes note replacements and a separate `prediction` argument. `goal_complete` validates both, but its score hash covers only the text.
- [`reviseDurable.ts`](src/server/durable/reviseDurable.ts) builds the ready take’s mood span from `Job.prediction`. A follow-up starts from the selected parent’s score text, with only that parent’s latest prediction anchors passed as a separate prompt hint. The selected text by itself cannot reproduce the mood shown for the take.

The implementation conflated preserving the original reference with moving current V/A/T out of the score. A different kind of record **inside the same file** can preserve that distinction; a second source of truth was not requested.

## Contract for a correction

1. **Edit one file.** A paint starts from the selected parent take’s exact text. The agent names `phraseslices_score.txt` to read the draft and updates notes and current V/A/T in that document. The paint target is the goal, not the prediction; current V/A/T reflects the music the agent actually writes.
2. **Validate and seal one snapshot.** `edit` returns deterministic diagnostics so the agent can repair the draft in context. `goal_complete` must reject invalid drafts and seal the exact text containing both notes and mood. Keep the existing musical boundary checks and preserve the parent’s effective mood outside the selected interval. Lint can validate the mood records, not guarantee the edit sounds like the target.
3. **Derive audio and mood from that same snapshot.** Compile the notes for rendering and parse the current V/A/T for the timeline, tension trace, and mood sampling. Derived API data or caches are fine; none should be an independent source of mood truth. Publish audio and mood together after the render is ready.
4. **Carry the exact snapshot forward.** A subsequent paint in the same agent conversation starts from the selected take’s complete file, including all mood changes that take inherited. Undo, redo, or painting after undo selects the corresponding notes and mood together. A failed or cancelled draft never becomes the parent.

## Edit boundaries

Boundaries are an existing concern, not a consequence of the one-file design. Today the UI applies each mood overlay only within its half-open paint interval `[startTick, endTick)`. The new format must preserve that behavior, including abrupt changes at either edge and unchanged interpolation outside the stroke. Bounded in-file mood spans are a candidate; the exact record syntax is still open. Plotting and mood sampling must agree at the edges.

**Acceptance check:** Seal two edits in different passages, then recover the second take’s full notes and displayed V/A/T from its sealed text alone, without the original file, a `Job.prediction` field, or the transcript. Check that outside both paints the effective mood is unchanged, including just outside the edges. Undo to the first take and paint again; the new goal must read the first take’s notes and mood, not the discarded branch’s.
