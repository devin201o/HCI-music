# Durable PhraseSlice Revise (dev experiment)

Run `pnpm prepare:revise` as for legacy Revise. With Node 22.19+ and a gateway model that supports the Responses API, set `REVISE_BACKEND=durable` in `.env` and restart Vite. Open `/`. Unset the flag to restore the score-patch backend. `REVISE_MOOD_MODE=assessed` always uses the separate legacy Gemini assessment path. Use only one dev server with durable Revise enabled per checkout.

The bundled [PhraseSlice score](../scripts/revise/fixtures/phraseslices_score.txt) is available to the agent as `phraseslices_score.original.txt` and is the source for **Show reference**. `read` requires an explicit filename. Only `phraseslices_score.txt` is writable. It starts with the selected take’s exact notes and mood; the host splits slices at the painted edges and adds one marked `@mood` line. The agent edits both the marked instrument bodies and that line by exact text replacement.

The current file is self-contained: its `@trajectory` and `@frame` records supply the base curve, and its inline mood records supply the revised V/A/T. For example:

```text
;# @mood {"startTick":240000,"endTick":241920,"anchors":[{"tick":240000,"v":0.1,"a":-0.4,"t":0.7}]}
```

Anchors start at the paint’s start tick. **Paint mood** uses writable slice starts. V/A are in `[-1,1]` and T in `[0,1]`. The curve interpolates between anchors and holds the last anchor up to, but not including, the end tick. Where spans overlap, the last record in the file wins within its bounds. Lint protects the original `@frame` records, inherited `@mood` records, track settings, and notes outside or crossing the selection. Invalid notes or mood can be repaired in the same goal; only `goal_complete` can seal the file. Lint does not prove the result sounds like the target.

## Draw tension curve

Choose **Draw tension curve** in the tool rail and drag on the mood trajectory. Higher means more tension. The timeline previews the snapped curve it will submit; release starts one `actualize_user_tension_drawing` goal. The selected take stays active until the revised audio is ready. This tool is only available with the durable backend.

The new draft includes a temporary `;# @user_request` comment with the drawn T knots. The agent changes the notes to realize the curve, keeps V/A as close to the selected take as the music allows, and writes the resulting V/A/T into `@mood`. The drawing’s knots are allowed as anchors even when they are not slice starts. Its end knot sets the curve’s left limit; at the end tick itself, the parent mood still applies. Both `edit` and `goal_complete` check the written tension across the entire selection against the original submission, even if the agent cleared the comment. A successful `goal_complete` removes the temporary request before hashing and rendering the resulting notes and mood.

## Take history and rendering

There is one durable conversation per video session. Each new paint starts from the take selected in the browser, not the last draft, including after Undo. The seal and render checkpoint are committed before rendering. A restart resumes a sealed render without another edit run; the exact sealed score text and the completed MIDI/WAV are published by a directory rename. The ready take’s full mood is parsed from that same text, not from chat history or a separate prediction field. The app keeps the previous audio until it can seek the new WAV, then selects the audio and predicted mood together. Reset starts a new session; Cancel and Reset discard late results. A browser still polling a known job can reconnect through a brief restart. Reloading the page does not discover old video sessions. The **Agent transcript** panel streams assistant text and tool arguments, and groups each tool with its result. Reset or video replacement opens a fresh transcript.

**Local data.** `.revise/durable-v2/revise.sqlite` holds session mappings, draft versions, tool diagnostics, and transcripts; `.revise/durable-v2/takes/` contains sealed `phraseslices_score.txt`, MIDI and WAV artifacts. These files are ignored and are not served directly. Existing data in `.revise/durable/` is left untouched and is not migrated. The new store pins the original score by hash; for a different baseline, stop Vite and move `.revise/durable-v2/` aside before restarting. `.revise/revise.log` records job IDs, parent, seal, tool rounds, lint failures, and elapsed time to ready.

## Verification

```sh
pnpm test src/server/durable src/state/reviseSession.test.ts
pnpm build
```

The tests cover lossless splitting, explicit file reads, lint and repair of invalid notes and mood, and SQLite recovery after sealing. A two-paint test compiles the stored score by itself and checks that the parsed mood matches the ready take, including exact paint edges. It then branches from the first take and checks that the second paint doesn’t leak into the branch. A drawing test checks that an approximate T curve fails both tools, then seals a cleaned score after repair. Playback state tests cover restoring derived mood on undo and keeping a drawing separate from the active mood until its audio is ready.

Historical live API smoke (before the one-file change): the configured Terra route streamed a function call and its result through Pi Durable 1.8.0. The `e94aa7b8` passage (214.125–225.750 s, V +0.63/A −0.43/T 0.92) produced a range-seekable WAV in **30.6 s**, with **3 tool rounds** and **0 lint failures**. The legacy replay failed after **2 proposals** in **32.5 s**: first a malformed Clarinet part, then a part one beat too long (`aa2bd86d`). A subsequent durable stroke used the accepted take's score in the same conversation. A branch from the original repaired a **Drums part one beat too long** within **4 tool rounds**. Vite was killed after the draft sealed; the same job rendered and became ready after restart in **23.7 s total**. Its duplicate submission returned the same take. All accepted drafts kept the original cue records and timing. These are single-run contract checks, not a listening comparison or a claim about the quality of the generated mood.
