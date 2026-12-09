# Arc Score

## Run it

Node 22.19+, npm, Responses API gateway.

```sh
npm install && npm run prepare:revise
cp -n .env.example .env # set LLM_* in .env
npm run dev
```

In this Wizard-of-Oz demo, load a local video to show the mood trajectory. The browser reads real frame previews, then Revise reveals the score's prerecorded trajectory. It does not infer mood from the uploaded video.
