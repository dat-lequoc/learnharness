# Same word, different spot

This is the completed Astra evaluation that the user approved: a 71.47-second narrated explanation of learned absolute positional embeddings, with a real Three.js chase and animated number diagrams. It is an archived result, **not a template or prescribed visual style for future videos**. The reusable starter is three directories above and its composition remains empty.

The source, narration mix and reviewed exports are preserved here. No original chat transcript, credential, model event log, dependency directory or build cache is included. [VERIFICATION.json](VERIFICATION.json) contains the measured results and export hashes; [the review](preview/review.md) records limitations, including the lack of a listening review.

## Watch

The stable local preview is [http://localhost:44762/](http://localhost:44762/). GitHub stores the [MP4](preview/video.mp4), [WebM](preview/video.webm) and [captions](preview/captions.vtt) for download; it does not host the HTML as a website.

To serve the archived player yourself, run these commands from this directory. If port 44762 is already serving the reviewed video, use that running server.

```bash
npm ci
npm run serve -- --dir preview --port 44762
```

## Re-render

The original narration is included at `public/voice.wav`, so no Astra account or TTS worker is required to render the preserved film. Node.js 25.8.1, FFmpeg/FFprobe and the system Lato font family were used for verification. Install Lato when reproducing the source layout; the exported videos already contain the rendered typography.

```bash
npm run typecheck
npm test
npm run frames -- --frames 15,1500
npm run render -- --out out/video.mp4
```

`src/park/` contains the character geometry, gait, lighting, camera and environment. `src/WordStage.tsx` and `src/Batch.tsx` explain the embeddings; `src/swap.ts` defines the checked exchange path. `src/cues.json`, `captions.json` and `narration.txt` retain the measured narration timeline and script. The production scripts are copies of the unrestricted boilerplate utilities. Five tests cover caption handling, motion clearance and planted-paw kinematics.
