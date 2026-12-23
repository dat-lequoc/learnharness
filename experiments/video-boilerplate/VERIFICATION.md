# Boilerplate verification

Checked on 2026-12-23 using Node.js 25.8.1, the pinned dependencies, FFmpeg/FFprobe and local Chromium.

| Check | Actual result |
| --- | --- |
| TypeScript | Both the standalone project and parent LearnHarness app passed `tsc --noEmit`. |
| Unit tests | 3 passed: subtitle timestamp rounding, multilingual text/formatting, and invalid caption/frame-range inputs. |
| Empty composition | Listed `Main`, rendered frames 0/15/29, and exported a one-second 1920×1080, 30 FPS H.264 MP4. |
| Arbitrary authoring | A temporary alternative entrypoint registered its own composition and accepted nested props, including an unrelated metadata field. A real Three.js mesh rendered to a 320×180, 12 FPS VP9 WebM. |
| Export inspection | FFmpeg fully decoded both exports; timestamp images and a motion excerpt were extracted. One technical fixture frame was visually inspected. |
| Actual browser playback | Chromium played the WebM to completion and sought to 0.1 and 0.6 seconds without page/video errors. Orange pixels were present; their horizontal centroid moved from 154.87 to 160.79, confirming the supplied color/travel props affected the export. |
| Local file server | HEAD, MIME/size, byte and suffix ranges, invalid ranges, unsupported method, missing file, directory listing and symlink containment passed. The test server was stopped afterward. |
| Audio mastering | A temporary one-second test tone was processed with custom loudness/peak targets; the copied video stream's hash remained identical. The output decoded and contained audio. This does not certify achieved loudness. |
| Optional TTS adapter | The existing local socket returned a 1.824-second, 24 kHz mono MP3 for a technical test phrase, confirmed with FFprobe. No voice was selected or listening-quality claim made. |
| Caption commands | Generated VTT and SRT from temporary multilingual, multiline cues. |

The live audio check exposed incorrect negative-number syntax in the README. The example now uses `--lufs=-18 --peak=-3`; the corrected syntax was exercised successfully with custom values.

Temporary scene source, props, captions, audio, video, image outputs and the compiled bundle were removed after verification. `src/Main.tsx` still returns `null`. Concise local logs and machine-readable checks remain under ignored `out/qa/`.

This validates production plumbing. No educational film, creative template, new Astra authoring turn or deployment was performed. Browser playback was checked with VP9; H.264 was rendered and fully decoded, not played in this Chromium installation. Educational quality, narration quality and full-length performance require review of an actual authored video.

The subsequent requested live Astra evaluation is documented separately in [the freeform trial report](FREEFORM-TRIAL.md). It preserves this empty starter and adds actual authoring, a reviewed 3D export and full player testing.
