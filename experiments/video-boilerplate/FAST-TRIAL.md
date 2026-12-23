# Two- and three-call video production

[Watch the three-call film](http://localhost:44762/fast/positional-fast-v2/) · [MP4](http://localhost:44762/fast/positional-fast-v2/video.mp4) · [Archived source and media](trials/archive/positional-fast-v2/README.md)

The bounded adapter worked on the real positional-embedding lesson: Astra authored a 69-second narrated film, reviewed rendered evidence, repaired its source, and reviewed the repair in **three actual model requests**. It invented the modular Three.js robots, motion, colors, typography and explanation. No human or helper model edited the creative source. The empty starter remains empty.

This establishes feasibility for this example, not guaranteed quality or instant video on every turn. The final film is visually stronger than the first bounded trial; equivalence to the earlier cat/dog film is not experimentally established. The normal production tool registry remains unchanged: this is a tested experimental adapter.

## Measured results

All runs used `openai-codex / gpt-6.3-astra`, the original `xhigh` setting and the same saved 123-message lesson. The pending exercise was dismissed only in isolated replays. The original chat and approved film at port 44762 remain unchanged.

| Measurement | Earlier freeform process | First bounded trial | Revised bounded trial |
| --- | ---: | ---: | ---: |
| Astra requests | 65 | 2 | **3** |
| First watchable draft | Not separately measured | 5m 39s | **5m 26s** |
| Authoring and self-review finished | Included in total | 6m 47s | **10m 36s** |
| MP4 ready / total workflow | 52m 28s | 10m 13s | **17m 45s** |
| Film duration | 71.47 s | 63.32 s | 69.04 s |
| Output tokens | 50,379 | 12,476 | 15,971 |
| Uncached input tokens | 264,272 | 107,208 | 136,990 |
| Cache-read input tokens | 10,915,968 | 79,872 | 191,616 |

These are observed runs, not averages or a controlled speed benchmark: the films differ, and the revised trial renders more review windows. The two new attempts used **five Astra requests in total**. One-time pipeline engineering, independent review, browser checks and publication are excluded from timed authoring runs. Usage is provider-reported accounting, not verified billing.

The first bounded film looked clean at settled endpoints but used repeated infographic layouts and briefly overlapped transition text. Its self-review missed those problems. We retained [that attempt](trials/archive/positional-fast-v1/README.md), strengthened general storytelling/review instructions, and added three encoded windows around measured narration boundaries. No template or prescribed metaphor was introduced.

The revised trial submitted its first source after 4m 56s. Speech and typechecking took 30.4 seconds. Astra's second request improved spacing, transitions, position labels and output-pattern contrast. That repair reused all 12 speech chunks. Across both revisions there were 11 new speech requests and 13 cache hits; one sentence was already cached from the first trial. The third request approved the rendered repair. Full 1080p software rendering then took 7m 09s.

## What became cheaper

`submit_video` accepts ordinary source files and narration together. Code handles files, cached speech, measured timing, TypeScript, bundling, captions, a watchable preview and actual review images. The agent no longer needs requests for installation, individual file writes, FFmpeg or polling. The hard budget refuses a fourth authoring request and leaves unapproved results marked as needing review.

The tools define no palette, scene layout, character, storyboard or visual vocabulary. `FrameCanvas` supplies renderer lifecycle and timing; the author supplies visible geometry and choreography. Archived films are historical outputs, never inputs to subsequent trials.

The interactive draft is available before encoding. Once encoded, new page loads play the MP4 natively, avoiding repeated 3D rendering on the viewer's device. Open previews offer a finished-video link without interrupting playback; unsupported codecs retain the interactive preview.

## Independent verification

- Eight boilerplate tests passed, including source-path protection, repairs, voice-aware caching and the model-call budget. A fresh branch dependency install and blank-project typecheck passed. Both authored revisions and the final player passed TypeScript checks.
- The final MP4 fully decoded. Native Chromium completed desktop playback and mobile seeking/end playback with 27 captions, no JavaScript/video errors and **zero dropped video frames**. One waiting event was recorded in each sequence, including initial seeking. Desktop playback took 69.13 seconds for the 69.04-second film. Byte-range serving passed.
- Independent encoded-image inspection covered eight overview frames, the 7.3–8.7-second token-isolation motion at 5 FPS, and the final state at 67.5 seconds. Detailed articulated robots, readable token/position labels, progressive vector patterns and distinct final inputs were visible. Astra separately reviewed eight stills and three encoded transition windows per revision.
- Interactive checks covered seeking, full desktop playback, captions and paused resizing. The framebuffer changes between 1152×648 and 366×205 with the displayed size and preserves visible 3D content.
- Software WebGL remains a limitation: the revised film averaged about 12.5 frame updates/second during concurrent export and 16.2 without export in the headless desktop test, with uneven gaps. Native video avoids that rendering load and reported zero dropped frames. Host measurements do not predict every viewer's GPU performance.
- Audio measured approximately −18.34 LUFS and −5.98 dBTP. **No listening review was performed.** Captions use estimated phrase timing. Small labels and dense vector patterns are easier to read fullscreen or in landscape on phones.

After generation, the outer agent improved only playback plumbing: native video delivery, resizing and paused-canvas redraw. These fixes were retested on the generated films; neither creative source nor encoded film was manually repaired. Detailed measurements, hashes, both revisions, exact narration and MP4 are in the [final archive](trials/archive/positional-fast-v2/README.md).

## Limits before every-turn use

The call-count target is achievable. Latency still comes from original authoring, visual review and software encoding. This does not justify promising an equally polished new film in seconds. Production chat integration, broader lesson coverage and faster rendering still need validation. See [the adapter documentation](fast/README.md) to reproduce the benchmark.
