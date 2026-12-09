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
