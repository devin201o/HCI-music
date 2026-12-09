# Arc Score

## Run it

Node 22.19+, npm, Responses API gateway.

```sh
npm install && npm run prepare:revise
cp -n .env.example .env # set LLM_* in .env
npm run dev
```

In this Wizard-of-Oz demo, load a local video to show the mood trajectory. The browser reads real frame previews, then Revise reveals the score's prerecorded trajectory. It does not infer mood from the uploaded video.

The first successfully processed Revise clip seeds a local dev-server cache of its thumbnails and cut times (not the video file). Reload that same file to skip frame sampling. Other clips still sample frames normally. Delete `.revise/demo-video-preview-v1.json` to seed the cache with a different clip. Set `VITE_DEMO_VIDEO_LOADING_MS` in `.env` to change the shared frame and trajectory loading time (default `5000`; `0` disables the staged delay). Uncached processing may take longer.

### Wizard-of-Oz replays

After installing dependencies, start the dev server and open `/?replay=true`. No `prepare:revise` step, `.env`, or API key is needed for replay. The original and revised WAVs are bundled; the only file you need to supply is the original demo MP4 (`Wile E Coyote & The Road Runner E33 - Hairied and Hurried.ia.mp4`).

Run the replays in any order. Each selects its own saved take and uses its own prompt, regardless of the current take or what's in **Prompt**. The replays don't stack, but **Undo** returns to the previous take.

- **Paint mood:** Paint near 3:55.875–4:09.500 at V +0.55, A +0.35, T 0.20 (Wry amusement).
- **Draw tension curve:** Start drawing near 2:09.125 and follow the faint guide through 2:33.750. The rise, dip, and second rise need only be approximate; the stroke snaps to the exact captured curve on release.
- **Prompt (addendum):** Paint near 2:43.875–2:50.625 at V +0.50, A +0.95, T 0.65 (Wicked glee). The selection snaps to the captured bounds and uses the prompt below. To show autocomplete, type `Hit` in **Prompt** and press **Tab**.

  > Hit the Coyote’s grin at 2:45 with a wonky, smug little brass fanfare—more sneaky than scary.

The Agent transcript streams the scripted edit. Durable still validates and seals the score, using the bundled revised WAV only when the seal matches. In a replay tab, Paint mood strokes outside the scripted passages use the live model and renderer if the live setup above is configured. Open `/` without the flag to edit any passage live.
