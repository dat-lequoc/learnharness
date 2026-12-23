# Bounded freeform production

This experimental path puts production work behind one `submit_video` tool. The agent submits ordinary React/TypeScript modules and independently named narration chunks. It still invents the story, visual design, scene structure and motion. There is no scene template or fixed storyboard vocabulary.

The intended request budget is two calls for authoring and review, or three calls for authoring, a repair, and review. `ModelBudget` blocks further authoring requests. A draft that fails the checks or exhausts its budget remains marked as needing review. There is no automatic approval fallback.

`pipeline.mjs` validates source paths, runs TypeScript, synthesizes narration through the supplied local Kokoro socket, measures speech timing, builds an interactive Remotion Player preview, renders representative images, and encodes three short motion windows across measured cue boundaries. The next agent request receives those actual images. Following approval, the pipeline renders and fully decodes the final 1080p MP4. The browser preview is available before final encoding finishes. Once the MP4 is ready, new page loads use native video playback; browsers without H.264 support retain the interactive preview. An open preview offers a finished-video link without interrupting playback. Add `?preview=1` to exercise the interactive path explicitly.

`runtime.tsx` supplies measured timing and an optional Three.js renderer lifecycle. The author supplies every visible object, material, light, camera and update function. Preview rendering sizes its WebGL framebuffer to the displayed canvas, capped at 60% of export resolution; exports use full resolution. The blank starter in `../src/` is untouched.

Repairs retain unchanged files and narration. The speech cache includes exact text, voice identity and audio-format version. Set `KOKORO_CACHE_KEY` explicitly if the same worker can change voice or settings without restarting. Captions use estimated phrase timing, not forced alignment. Successful audio loading or metadata inspection is not a listening review.

## Reproduce the saved-lesson benchmark

Run from the LearnHarness repository root after installing its dependencies and this experiment's dependencies. The saved source chat identified by `../trials/fixtures/positional-embedding.json` must exist and match its recorded hash. This driver uses an isolated data directory and does not modify the original chat. Configure the same Codex provider/profile used by the normal app.

```bash
trial_id=positional-fast-v1
export LH_DATA_DIR="$PWD/experiments/video-boilerplate/out/fast/$trial_id/data"
export KOKORO_SOCKET=/path/to/voice.sock
export VIDEO_PREVIEW_ROOT=/absolute/path/to/the/existing/preview/server/root
export VIDEO_PREVIEW_URL=http://localhost:44762/
node --import tsx experiments/video-boilerplate/fast/live.mjs "$trial_id"
```

Use a fresh ID for each attempt. The driver refuses to overwrite an existing run. It publishes beneath `fast/<trial-id>/` on the existing server; it does not choose a new port or replace the original film at `/`.

`live.mjs` runs the real chat handler and teacher agent, with the saved model and thinking setting, an appended production guide, and an explicit video-only tool registry. It records model calls, provider usage, speech calls/cache hits, phase timings, revisions, source hashes and failures. Public text/tool events are retained; private reasoning is not copied into the benchmark event log. No helper model generates or repairs the creative source.

For an independent browser check, supply a Chromium executable and the resulting URL:

```bash
CHROME_PATH=/path/to/chromium node experiments/video-boilerplate/fast/verify-browser.mjs \
  http://localhost:44762/fast/positional-fast-v1/ \
  experiments/video-boilerplate/out/fast/positional-fast-v1/browser
```

This checks full desktop playback, mobile seeking and end playback, narration loading, captions, layout overflow, JavaScript errors and frame timing. Inspect the generated screenshots and exported motion too. A three-call self-review is not a guarantee of educational quality. Report independent review effort separately from the bounded authoring turn.

This remains an experimental backend adapter and benchmark, not a deployed production chat-video tool. The normal tutor's default prompts and registry are unchanged.

## Optional latency experiments

| Environment variable | Default | Optional values / effect |
| --- | --- | --- |
| `VIDEO_CONTEXT` | `full` | `lesson`: verified fixture facts plus system/tool messages and the current video conversation; older user/assistant history omitted |
| `VIDEO_THINKING` | Saved lesson setting | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`; provider support still applies |
| `VIDEO_REVIEW_MODE` | `renderer` | `player`: one persistent browser page, eight stills and three 10 FPS encoded motion windows; Webpack deferred until export |
| `VIDEO_RENDER_HEIGHT` | `1080` | `720` or `540`; changes encoded resolution and managed Three.js framebuffer, never final 30 FPS |

After configuring the environment above, reproduce the settings used by the faster trial with a fresh ID:

```bash
trial_id=positional-speed-new
export LH_DATA_DIR="$PWD/experiments/video-boilerplate/out/fast/$trial_id/data"
VIDEO_CONTEXT=lesson VIDEO_THINKING=high VIDEO_REVIEW_MODE=player VIDEO_RENDER_HEIGHT=720 \
  node --import tsx experiments/video-boilerplate/fast/live.mjs "$trial_id"
```

The existing preview server must be reachable by the renderer for player review. `?preview=1&capture=1` opens the composition without the outer player UI; it does not change authored content. Review proxies are not a substitute for inspecting the final export at full frame rate. The `lesson` option is backed by this fixture's verified facts, not an automatic summarization of arbitrary lessons.

The installed `pi-ai` SDK stores policies and tools in transcript system messages. `context.mjs` preserves all such messages and the complete current tool/review exchange. `live.mjs` validates both normalized tools and the provider payload, including inline `additional_tools`. The budget counts attempted wrapper calls, so a rejected pre-dispatch attempt can consume a slot without a provider inference. See [the latency report](../SPEED-TRIAL.md) for the failed attempts, measured gains and material visual tradeoff. Lower resolution did not accelerate the unchanged robot export in the measured comparison.

The native-MP4 verifier supports non-default dimensions:

```bash
CHROME_PATH=/path/to/chromium node experiments/video-boilerplate/trials/verify-browser.mjs \
  --project /path/to/project-with-out-video-mp4 \
  --url http://localhost:44762/fast/positional-fast-v5/ \
  --width 1280 --height 720 --out /path/to/verification
```
