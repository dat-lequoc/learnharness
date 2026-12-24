# On-demand visual explanations

The normal tutor can now author a complete browser explanation through the
existing `demo` tool. Text, tables and inline diagrams remain the default.
The tutor uses a playable explanation for a request or a specific important
sticking point, then reuses it for follow-up questions.

The tutor owns the examples, layout, typography, colors, controls and motion.
There is no required scene template or palette. Code becomes the visual only
when that is what the learner needs; a general explanation is not automatically
a code walkthrough. Existing spatial scenes and older demo formats still work.

## Production path

Provide `title`, a brief description of the actual controls, complete `html`
and an interaction `probe`. Inline classic JavaScript is syntax-checked without
running it in Node. The existing browser service then opens the document inside
an opaque-origin frame at 390px and 1100px widths. Both views must show content,
avoid horizontal overflow and browser errors, and pass the supplied control check.

Only self-contained content is supported in this path: no remote scripts,
imports, storage, native bridges or network dependencies. The delivered document
gets a restrictive CSP, while its authored styling is preserved. A quiet reading
pause is not rejected as a failed animation. No audio or MP4 generation is needed.

The short check completes inside the tool call. The existing job runner queues
the durable demo marker before the tutor's next response. This removes a redundant
intermediate reply and lets an open coding exercise receive the visual in the
same turn. The job still uses normal persistence, cancellation and delivery;
there is no second authoring-model request. Verification has a time limit and
failed documents are withheld.

The existing LearnHarness and Evolve Brain demo readers display the result.
There is no new player, Android production-code change or required APK update.
The tutor's existing demo enable/disable setting remains in force.

## Coding flow

Failed submissions keep the same exercise open. In Code Lab, help can be requested
in the current attempt's notes. The existing plain-text input guard and explicit
Skip & send behavior remain unchanged; an ungraded message is not silently treated
as an answer or a dismissal.

After a successful submission in an agreed continuing course, the tutor gives
brief feedback, teaches the next necessary idea and opens the next runnable task
in that same turn. It stops at the requested endpoint or an unresolved misconception.

## Measured verification, 2026-12-24

All model runs below used Astra High. Native runs used the real chat handler and
normal agent factory, without the earlier experimental tool/guide injection.
The operator was a simulated learner; these results do not measure human retention.

| Case | Tutor/provider responses | Completed turn |
| --- | ---: | ---: |
| First failed row-normalization submission | 1 | 8.3 s |
| Requested visual with the exercise still open, initial integration | 3 | 43.6 s |
| Same failed-exercise state, final delivery path | **2** | **43.3 s** |
| Corrected code → next NLL exercise, initial integration | 1 | 26.4 s |
| Corrected code → next NLL exercise, final path | 1 | 29.4 s |
| Final NLL submission and course completion, final path | 1 | 12.5 s |
| Fresh request through deployed HTTP API, initial integration | 5 | 75.8 s |
| Fresh request through final deployed HTTP API | 4 | 68.9 s |

Fresh requests include the normal prober handoff and planning. A warm lesson's
two-call visual is not a two-call claim for starting a whole new course. The
generated documents differ between runs: the exact-state replay removed one
response but did **not** establish a substantial wall-clock speedup. The measured
HTTP difference is also not a controlled performance guarantee. Model authoring
remains most of the wait.

The native lesson began with text and a static diagram, kept a deliberately wrong
submission open, produced a visual only on request, accepted the correction and
opened NLL immediately. Both requested concepts completed. The final visual replay
preserved the same pending question; its subsequent correction and NLL submission
also passed. No learning history from these isolated runs was imported into the
user's profile. Disposable HTTP-test sessions and their graph traces were removed.

The direct complete-document demo jobs recorded no authoring-worker model usage.
Conversation response counts exclude unrelated background graph extraction.

### Display and build checks

- 72 focused tests passed in both the working source and the publication checkout,
  including real Chromium tests. Parent TypeScript checking passed in both.
- The unchanged slow draft that previously failed a short motion sample passed
  the production verifier. Broken controls and overflowing layouts failed.
- Delayed verification was tested to complete and queue delivery before the
  authored tool call returned. Existing legacy demo, recovery and cancellation
  checks remained passing.
- The packaged server build and smoke gates passed, including Roadmaps activation,
  assets and `get-state`. The final release is `release-20261224-021251` on port 3480.
- The exact first broadcasting artifact passed six configured native Android 17
  checks, restart, reopening and fixture cleanup. Its content hash matched the
  supplied HTML; the XML, GIF, screen recording and JSON receipts were retained.
  Captured divisor selections and calculations were visually inspected.
- The final deployed sampling artifact passed five additional native Android 17
  checks, including two fixed-ticket draws producing **ANN versus ANA**, reset,
  a random draw, restart and reopening. Its exact HTML hash matched. Native
  captures showed both complete probability rows, readable labels, touch controls
  and the explanatory note without clipping. Both the selected and reopened states
  were visually inspected.

The Android runs verify real Evolve Brain display using supplied generated
content. They are distinct from the separate live HTTP generation test; they are not
a claim that these device runs performed live server synchronization.

### Preserved failures and limits

The test driver first tried a plain-text follow-up while a plugin question was
pending. The existing API correctly refused it without changing the exercise.
The real attempt/notes channel then worked and preserved the draft. Publication
checks initially lacked generated legacy scene assets; running the normal scene
build fixed that setup issue. A stale prompt assertion was updated for the user's
requested on-demand-or-important-difficulty policy. These attempts are not hidden
as successful tutor turns.

An initial desktop sampling screenshot was blank despite passing interaction
checks. A live recheck with a single panel and three open panels, waiting for
browser paint before capture, showed the full diagram and working controls.
Both captures were visually inspected. The initial blank capture and recheck
report are retained; no production behavior changed for this follow-up.

Syntax and control checks do not prove that every future explanation is factually
correct, aesthetically strong or effective for learning. The checked cases and
the actual native captures are the evidence for this release.

The [sanitized review archive](../experiments/video-boilerplate/journey/archive/native-integration/index.html)
contains all three reviewed artifacts, native-run public text, HTTP measurements
and Android proof. Private model reasoning, hidden grading code and raw transcripts
are excluded.
