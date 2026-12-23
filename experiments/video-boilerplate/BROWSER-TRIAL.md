# Browser animation, without video export

[Open the lesson](http://localhost:3480/chat/chat_my0rihyw_c68d286a) ·
[Standalone animation](http://localhost:44762/browser/positional-browser-v1/) ·
[Archived artifact and Android proof](trials/archive/positional-browser-v1/README.md)

The user clarified that a compilable, verifiable explanation displayed in Evolve
Brain matters more than MP4 output. The new path returns ordinary self-contained
HTML through the existing demo artifact format. It requires no Android player
change and no MP4 or audio generation.

| Measurement | Observed trial |
| --- | ---: |
| Model / thinking | Astra / high |
| Actual model requests | 2 |
| Source revisions | 1 |
| Compiled and browser-checked artifact ready | 51.318 s |
| Entire model turn | 57.183 s |
| Syntax and browser checks | 2.844 s |
| Delivered HTML | 6,592 bytes |
| Total output tokens | 1,777 |
| Authored playback duration | 22.5 s |

The animation progressively shows identical token vectors, different position
vectors and their different sums. Values are explicitly illustrative; the actual
token-257 occurrences at positions 2 and 3 are preserved. Pause, Resume and Replay
work by touch. The author chose the styling and motion. No creative source was
manually repaired. This is a shorter, silent explanation, not an equivalent movie
production benchmark. One observed run does not establish a latency guarantee.

Fourteen boilerplate tests passed. Inline script syntax, actual isolated browser
execution, phone/desktop fit, visible motion and the interaction probe passed.
The returned HTML was installed as a normal demo in a new session on the existing
3480 server, and the actual app opened and paused it. The API returned byte-matching
HTML. The original saved lesson was not changed. The standalone preview uses the
existing 44762 server. The first app navigation check timed out waiting for network
idle; the corrected harness waited for DOM readiness and the actual demo control.

Evolve Brain's existing APK displayed the **exact same HTML hash** on an Android 17
virtual device. BrowserAnimationTest checked visible teal artwork, full playback,
Pause/Resume, Restart and reopening, then removed its synthetic lesson. The device
test passed in 41.091 seconds. Its GIF checkpoints and screen recording were
inspected: the Home preview is deliberately clipped by the app's existing card;
Open demo shows the full animation and controls. The recording includes the final
combined vectors and successful replay. This native test injects supplied content
through the app's persisted artifact projection; it is not a live server-sync or
personal-phone connectivity test. Server delivery and native display were checked
separately with matching content.

Engineering, independent inspection, publishing and Android test startup are
excluded from the 57-second authoring result. The new authoring tool remains an
experimental adapter; it is not automatically enabled for all ordinary tutor turns.
There is no new APK to install for the demonstrated format.

The Android verification harness is preserved in [Evolve Brain commit 9b74448](https://github.com/dat-lequoc/evolving-brain/commit/9b74448). Only instrumentation, runner and documentation changed in that repository; no production APK change was needed.
