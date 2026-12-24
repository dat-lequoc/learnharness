# Video production boilerplate

An empty Remotion project with rendering and media-review utilities. It contains no lesson, example film, visual components, palette, fonts, scene templates or constrained storyboard format. The authoring agent owns the creative work.

`src/Main.tsx` returns `null`. Replace it with the authored video and add whatever modules the project needs. `src/Root.tsx` only registers a composition; it can also be replaced. `video.settings.json` holds editable technical defaults (1080p, 30 FPS, one blank second). React, Remotion and Three.js support are installed locally. The surrounding LearnHarness app does not load these dependencies or instructions at runtime.

## Start

Use a current Node.js release and install FFmpeg/FFprobe for the media utilities. Run these commands from this directory.

```bash
npm ci
npm run studio
```

Read `AGENTS.md` before authoring. Develop the story and visual treatment from the user's brief. There is no fixed sequence of scenes or per-scene JSON to fill in. Ordinary React components and their chosen props are the source of the video.

## Render and review

```bash
npm run typecheck
npm test
npm run compositions
npm run frames -- --frames 0,15,29
npm run render -- --out out/video.mp4
npm run inspect -- --input out/video.mp4 --times 0,0.5
npm run inspect -- --input out/video.mp4 --window 0:1 --fps 4 --out out/motion-review
npm run serve -- --dir out --port 44762
```

The sample frame numbers above apply to the initial blank second; choose meaningful frames and windows for the authored film. `inspect` fully decodes the actual export, writes metadata, and optionally extracts images and a motion excerpt. It does not claim that a frame is visually correct or that narration sounds natural. Review those artifacts. The local server exposes only the chosen output directory, supports video seeking, and binds to loopback.

`render`, `frames` and `compositions` accept `--entry path/to/entry.ts`, `--composition ID`, `--props props.json` and `--gl renderer`. Props are passed directly to the authored composition without a storyboard schema. Rendering additionally accepts `--codec`, `--concurrency` and `--out`. The default headless renderer uses bundled Chrome and software WebGL; set `REMOTION_GL` or `--gl` for another supported renderer. No browser executable or personal machine path is embedded.

Remotion's own license applies. `REMOTION_LICENSE_KEY` supplies a configured key; the default is the free evaluation key used by these local experiments. `--production` sets the renderer's production flag. This switch is not publication or deployment.

## Optional audio utilities

Use any recorded or generated audio. These utilities do not prescribe a voice or provider:

```bash
npm run audio -- probe --input public/narration.mp3
npm run audio -- tts --text narration.txt --out public/narration.mp3 --socket /path/to/voice.sock
npm run audio -- master --input out/video.mp4 --out out/mastered.mp4 --lufs=-18 --peak=-3
```

The TTS adapter speaks the existing Kokoro worker's plain-text Unix-socket protocol. It requires an explicitly supplied socket or `KOKORO_SOCKET`; it does not install a model, change the worker, or choose its voice. Other audio sources can be added directly to the composition. The optional mastering command retains the original and verifies that its video stream was unchanged. `--codec` selects the audio codec when needed.

## Optional captions

Supply your chosen cue timings as an array of `{start, end, text}` using seconds, then convert them:

```bash
npm run captions -- --input captions.json --out out/captions.vtt
npm run captions -- --input captions.json --out out/captions.srt
```

The timing may come from speech alignment, transcription, recording or authoring. This helper does not dictate narration chunks or scene structure.

## Scope

This is a standalone authoring workspace, not a deployed LearnHarness video tool. No default tutor prompt, production tool registry or old lesson output was replaced. Reviewed trial films are kept separately under `trials/archive/`; the reusable starter remains blank. The previous experiments under `../tensor-lesson/` are retained as historical results.

See [verification results](VERIFICATION.md) for the actual rendering, playback, audio and caption checks and their limits.

## Bounded production experiment

The [fast production adapter](fast/README.md) bundles source submission, measured narration, compilation and rendered review into one tool operation. It targets two or three model requests while preserving freeform source authoring. Interactive playback becomes available before the final MP4 render. See [the benchmark report](FAST-TRIAL.md) for measured performance and quality limits; this is not yet a deployed chat feature.

The [latency follow-up](SPEED-TRIAL.md) measures optional context reduction, persistent-player review and export settings. A three-call trial finished in six minutes with simpler visuals; unchanged-source experiments did not establish a 3D export speedup.

For immediate in-app display, the [lightweight browser path](browser/README.md) produces self-contained HTML demo artifacts. The [real two-call trial](BROWSER-TRIAL.md) finished in 57 seconds and its exact output passed Evolve Brain Android 17 playback and touch checks.

The [selective-visual Makemore journey](JOURNEY-TRIAL.md) exercises a fresh course
through the real tutor and Python Code Lab, measures actual waiting and reserves
animations for specific difficulties. Its [diagnostic harness](journey/README.md)
keeps simulated learner progress isolated from the user's own lessons.

The subsequent [production integration](../../docs/browser-explanations.md) adds
freeform HTML authoring to the normal tutor's existing demo tool. It verifies and
delivers the document in the same turn, preserves the author’s visual choices,
and uses the existing web/Android player. The Remotion starter remains separate.
