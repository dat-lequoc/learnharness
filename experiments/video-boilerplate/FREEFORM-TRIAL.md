# Actual Astra run: positional embeddings

[Watch the revised video](http://localhost:44762/) · [MP4](http://localhost:44762/video.mp4) · [Offline package](http://localhost:44762/positional-embeddings.zip)

The source and reviewed media are also preserved in [the versioned evaluation archive](trials/archive/positional-embeddings/README.md). The links above point to the existing local preview, not a public deployment.

Astra authored a 71.47-second, 1920×1080, 30 FPS narrated explainer from an empty copy of the boilerplate. It chose the story, palette, typography and animation. The final film uses an articulated Three.js cat/dog chase, moving words, component-wise vector addition and the learner's actual token-257 examples. It contains no code walkthrough or solution to the unfinished exercise. The reusable starter still returns `null`.

My visual assessment: this is substantially clearer than the earlier code trace. The word-order reversal establishes a reason to care about position; orange values follow the word while green values belong to fixed locations. The addition is demonstrated with corresponding components. The actual batch appears after the intuitive explanation. There are still quiet diagram sections, and small labels benefit from landscape/fullscreen viewing on phones. This is one successful example, not a guarantee of teaching quality for arbitrary topics.

## What actually ran

The original 123-message session `chat_mxndlj9h_f89a13d5` was replayed through the real `handleChatRequest` and `createTeacherAgent`, using Astra (`gpt-6.3-astra`) and the saved `xhigh` setting. A thin experimental integration supplied an on-demand guide and export-inspection tool; Astra used its normal filesystem/shell tools to write the animation source. There was no predefined scene vocabulary or storyboard schema.

The pending exercise was canonically dismissed only in the isolated replay so the follow-up could run. Both live turns and the final integrity check verified that the source chat was unchanged. Starter-file hashes were unchanged during each live turn. All authored episode files are under ignored `out/trials/positional-freeform-v1/project/`; no visual template was added to the starter.

This is a real tutor-backend authoring/rendering trial followed by browser testing of its player. It is not a deployed video feature inside the production chat UI. The local preview server is left running on port 44762.

## Effort and corrections

| Measurement | Initial freeform draft | Corrective 3D turn | Total |
| --- | ---: | ---: | ---: |
| Astra requests | 31 | 34 | 65 |
| Live turn time | 21m 06s | 31m 22s | 52m 28s |
| Full MP4 rendering | 116.0 s | 242.7 s | 358.7 s |
| Output tokens | 25,683 | 24,696 | 50,379 |
| Uncached input tokens | 172,083 | 92,189 | 264,272 |
| Cache-read input tokens | 3,652,352 | 7,263,616 | 10,915,968 |

These timings include the respective authoring turns' previews, audio work, encoding and self-review. They exclude initial harness preparation and the independent final checks. Token counts are provider usage records, not verified billing. No controlled efficiency baseline was run, and the previous fixed-renderer trials used a different thinking level.

The first guide did not adequately carry over the user's requirement for genuine 3D moving characters, so Astra initially drew SVG animals. A corrective live follow-up made that requirement explicit. This was a test-adapter omission, not evidence that the empty starter itself prescribed a flat style. Astra rebuilt the characters and environment in modular Three.js source. The first preview also had a word/number overlap; Astra's own review corrected it, and the follow-up strengthened its clearance checks. No reviewer manually wrote or edited the narration or scene source.

The initial workspace copy omitted the boilerplate tests and ignore file; the harness copy was corrected during the run. One encoded-image inspection exceeded the tool's batch limit and was retried. The pixel checker was refined to separate changing highlights from stationary number glyphs. Initial outputs, corrections and public tool events are retained rather than discarded.

The boilerplate saved setup and production plumbing, but freeform animation still required substantial authoring and review. This was not a one-shot quality success.

## Verification and its limits

- The app, blank boilerplate and authored project passed typechecking. All five authored-project tests passed, including motion clearance and 409 world-space foot-contact checks.
- Encoded MP4 and WebM scans covered all 73 frames of the critical exchange. They found no orange pixels crossing the stationary word, stationary green number glyphs, and at least 31 pixels of vertical clearance above “chase.”
- Independent Video Understanding inspection covered eight times across the actual revised export, the 2–4 s 3D turn at 3 FPS, and the 49.2–50.8 s swap at 2.5 FPS. The inspected MP4 is byte-identical to the served MP4.
- Independent Chromium testing completed the whole desktop video at normal speed. Mobile seeking and end playback passed. All 36 caption cues loaded; chapter buttons, 0.65× replay and automatic restoration of normal speed worked. There was no horizontal overflow or JavaScript/video error. Seeking canceled some in-flight media requests, recorded as `ERR_ABORTED` in the report.
- MP4 decode passed. Independent playback exercised the WebM fallback; Astra also checked both codecs using bundled Chromium. The final archive's MP4, WebM, HTML, captions and poster match the served files.
- Measured MP4 audio was −18.25 LUFS and −5.97 dBTP. Astra checked narration segment activity and alignment with the reference mix. Caption timings are estimated phrases, not forced word alignment.

**No listening review was possible:** this session does not support audio input. Voice naturalness, pronunciation and subjective audiovisual pacing are not certified. Frame sampling and browser playback also do not replace a human comprehension study.

Published evidence: [verification summary and media hashes](trials/archive/positional-embeddings/VERIFICATION.json), [author's review](trials/archive/positional-embeddings/preview/review.md), [archived source and exports](trials/archive/positional-embeddings/README.md), and [replay harness](trials/README.md). Full native replay records, model events, browser logs and intermediate renders remain local under ignored `out/trials/positional-freeform-v1/`; they are not published with the source.
