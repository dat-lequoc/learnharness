# Video latency follow-up

The new live Astra trial reached a draft in **1m54s**, finished self-review in **4m04s**, and delivered its MP4 in **6m00s**, using three requests. It also produced a much simpler SVG film. This is a useful faster option, **not evidence of equal-quality 3D production in six minutes**.

[Watch the faster film](http://localhost:44762/fast/positional-fast-v5/) · [Original 3D film](http://localhost:44762/fast/positional-fast-v2/) · [Same 3D source at 720p](http://localhost:44762/fast/positional-robots-720/) · [Archived source and evidence](trials/archive/positional-fast-v5/README.md)

The app remains on port 3480 and previews on 44762. These changes are in the experimental adapter; they do not install a video tool in the production tutor. No scene template, color palette or character library was added. The blank starter is still empty.

## What changed

- Optional lesson context retains the verified lesson facts, every system/tool-declaration message, and the complete current video request/review conversation. Older user/assistant history is omitted. Missing request anchors fail closed. This mode is specific to the verified lesson fixture, not a general-purpose conversation summarizer.
- Optional player review reuses one Chromium page for eight overview images and three encoded motion windows. It seeks the actual Remotion Player deterministically and defers Webpack until export. Proxies are 10 FPS; the final movie remains 30 FPS. The existing renderer review remains the default.
- Optional thinking level and export resolution enable measured comparisons. Defaults still use the saved thinking level, full context, renderer review and 1080p. Export resolution also controls the Three.js framebuffer.
- Provider validation checks both top-level tools and inline `additional_tools`. The installed SDK carries policies and tool declarations in transcript system messages; dropping those removes the production tool. The player shell's capture CSS is scoped so it cannot hide an author's own headings or footers.

## Observed live runs

Both trials used Astra and the exact saved positional-embedding lesson, in isolated chat copies. V5 retained the normal teacher policies, with three, five and seven selected messages instead of 125, 127 and 129. It generated a repair, reused all ten speech chunks, then approved its own rendered result. No helper model or manual creative edit was used.

| Measurement | V2: detailed 3D | V5: simpler diagrams |
| --- | ---: | ---: |
| Thinking / context | xhigh / full | high / verified lesson |
| Review / export | renderer / 1080p | persistent player / 720p |
| Actual Astra requests | 3 | 3 |
| First preview | 326.329 s | 114.435 s |
| Self-review complete | 635.722 s | 243.865 s |
| MP4 ready | 1064.539 s | 360.372 s |
| Export phase | 428.790 s | 116.478 s |
| First request input tokens | 80,206 | 18,922 |
| Total output tokens | 15,971 | 5,166 |
| Film duration | 69.035 s | 64.320 s |

These are individual observations, not averages or a controlled attribution of each setting's effect. Story, source complexity, thinking level, context, review path and resolution changed together. The 66% shorter end-to-end time cannot be attributed solely to pipeline improvements. Provider token accounting is not verified billing. Independent review, engineering, publication and browser checks are excluded from these timed authoring runs.

## Experiments on the unchanged 3D source

Persistent-player review at 30 FPS took **52.604 seconds including its build**, versus approximately 75 seconds for the earlier Webpack-plus-review path. That comparison used the original robot film. The production option uses 10 FPS proxies to reduce review work further; it is not a full-frame-rate export-quality check.

Generic opaque-mesh batching did not help the tested 90-frame segment: **30.395 seconds baseline versus 32.480 seconds batched**. The candidate was removed from production code.

The complete robot film was also rerendered at 720p, with **zero model calls** and identical creative-source hash `1e34be17bb2460884a553102bbdad7479da2b8bac83c379519d2edbdb42f5e05`. Export took **529.321 seconds**, slower than the earlier 428.790-second 1080p export. Total rerender/review time was 560.300 seconds; lazy bundling is included in the export timing. These runs were not simultaneous controlled benchmarks, but they clearly do not establish a resolution-related speedup. Software WebGL on this four-core ARM host remains expensive. Neither batching nor 720p is advertised as a proven 3D acceleration.

## Failed attempts are included

V3 dispatched one Astra request (22.916 seconds). The first context filter lost system/tool declarations; the model returned an outline instead of using the unavailable tool. V4 claimed one budget slot but the payload guard rejected it before dispatch because it looked only for top-level tools. It had zero provider usage and **zero dispatched inference requests**. V5 fixed both issues and dispatched three successful requests. This iteration therefore used **four actual Astra requests across three attempts**, plus rendering-only experiments. Raw `modelCalls` counts attempted wrapper calls in the pre-dispatch failure; it must not be interpreted as provider usage there.

## Independent quality and playback checks

V5's final encoded MP4 was sampled across 0–60 seconds and at 5 FPS over 9.0–10.4 seconds. The two token pills visibly move into the lookup explanation. The actual eight-row batch, reuse of each position vector, two-component arithmetic and distinct final inputs are readable. The patterns are explicitly schematic. The design is largely a sequence of clean diagrams with fades and movement, much less visually ambitious than the robot film. Dense batch labels are small on phones. It does not reveal the pending exercise implementation.

The unchanged 720p robot export was inspected over 7.3–8.7 seconds at 5 FPS and at 67.5 seconds: the detailed robots, traveling platforms, token labels and distinct final vector patterns remain visible. This is sampled inspection, not a claim that every frame was reviewed.

Both MP4s fully decoded and passed native Chromium desktop full playback plus mobile seeking/end playback, external captions and byte-range serving. V5 has 26 caption cues; the robot film has 27. Browser reports retain waiting events and aborted range requests during seeking rather than claiming every request succeeded. Neither had JavaScript/video errors. V5 recorded zero dropped frames. Narration has an audio track and measured levels; **no listening review was performed**. Captions use estimated phrase timing.

Eleven boilerplate tests passed, including the system/tool preservation regression. TypeScript passed for the blank project, both authored revisions and generated players. A five-second Three.js smoke export exercised the new review path and exact 1280×720 output. A live capture regression on both actual films checked frame seeking, viewport size, normal player headings and authored HTML heading/footer visibility after the capture-CSS fix. The original saved chat still matches its recorded hash.

## Next performance work

For the detailed style, compare the exact approved source and narration on a rendering worker with a different graphics configuration, checking pixels and frame timing before claiming improvement. The adapter currently explicitly selects software WebGL; a hardware render comparison has not been run. Also measure cold versus warm narration/build costs separately. Keep the early interactive preview while the downloadable MP4 finishes, a behavior already supported by the adapter.

A broader set of lessons and repeated trials is needed before promising this speed on every turn. Lower thinking and simpler generated scenes remain optional tradeoffs, not the default quality target. Configuration and reproduction commands are in [fast/README.md](fast/README.md); concise measurements and failed-attempt accounting are in [benchmarks.json](trials/archive/positional-fast-v5/benchmarks.json).
