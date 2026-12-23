# Live freeform authoring trial

This harness runs the normal LearnHarness chat handler and teacher against an isolated copy of the saved positional-embedding lesson. It adds only an on-demand production guide and encoded-frame inspection tool. Astra authors ordinary source with its normal filesystem and shell tools; there is no scene specification or fixed visual renderer.

The source chat and blank boilerplate are hashed before and after the run. The learner's pending exercise is silently dismissed only in the replay copy, using the application's existing dismissal operation. The request is a new test follow-up, not a historical learner message. The original model and thinking settings are retained.

The harness copies the blank project into `out/trials/<id>/project`, shares the already installed dependencies, records public tool events and provider usage, and preserves the authored source and exports for review. Model reasoning is excluded from the event log. An existing trial is never overwritten. The verified lesson facts are versioned in `fixtures/positional-embedding.json`; its native chat remains private under `data/chats/`. A changed source hash blocks the replay until that evidence is refreshed. Replaying this exact historical turn requires that original local chat. The archived film can be watched or rendered without it.

From the repository root, with the existing Astra relay configuration and compatible TTS service available:

```bash
export LH_DATA_DIR="$PWD/experiments/video-boilerplate/out/trials/positional-freeform-v1/data"
export KOKORO_SOCKET=/path/to/existing/voice.sock
node --import tsx experiments/video-boilerplate/trials/live.mjs positional-freeform-v1
```

Inspect `live.log` when stdout is redirected, `events.jsonl`, `live-report.json`, the author's plan/source/narration, and actual encoded media. The browser checker accepts the authored project and its running local preview:

```bash
CHROME_PATH=/path/to/chromium node experiments/video-boilerplate/trials/verify-browser.mjs \
  --project experiments/video-boilerplate/out/trials/positional-freeform-v1/project \
  --url http://localhost:44762/ \
  --out experiments/video-boilerplate/out/trials/positional-freeform-v1/browser-check
```

It checks actual exports, audio presence/levels, a full desktop playback, mobile seeking/end playback, captions, responsive overflow and byte-range serving. These checks supplement visual and narration review; they do not establish teaching effectiveness.

When present, chapter buttons and the authored slow-replay control are exercised too. To continue the same isolated authoring conversation, supply a new feedback text file as the third argument to `live.mjs`; the workspace and chat are reused, while events and receipts are written under a distinct follow-up name. Preserve the prior export before requesting a revision. The [completed trial report](../FREEFORM-TRIAL.md) records both passes and the actual quality findings.

This is an in-process replay through the real tutor backend plus a separate browser check of the resulting player. It does not install or deploy a production chat-video integration. Raw trial runs remain ignored. The approved episode's source and reviewed media are preserved separately in [the versioned archive](archive/positional-embeddings/README.md); this is an evaluation artifact, not a starter template. `src/Main.tsx` in the reusable boilerplate remains empty.
