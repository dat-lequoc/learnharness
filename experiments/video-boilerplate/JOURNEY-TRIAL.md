# Makemore from scratch with selective visual explanations

Follow-up: the [production integration](../../docs/browser-explanations.md) is now
deployed. The measurements and experimental-scope statements below describe this
earlier complete-course trial.

Measured on 2026-12-24 using Astra High, a fresh isolated lesson, the real
LearnHarness chat handler and Python Code Lab. The operator played a simulated
learner with basic Python and no PyTorch experience. This is a workflow and
software-latency evaluation, not a human learning or retention study.

The completed scope was the first complete Makemore model: character pairs,
counts, sampling, normalization, loss, smoothing, validation, a trained neural
bigram model, regularization, final evaluation and an independent transfer task.
It does not cover the later MLP, backpropagation, normalization or transformer
courses in the full Makemore series.

## Result

The lesson completed in **27 tutor turns**, with **15 passing coding submissions**
and **3 answered ordinary quizzes**. Only **2 distinct playable explanations**
were delivered. The other **25 turns** used text, tables, equations, inline
diagrams and Code Lab. Both visuals explained an idea; neither was a line-by-line
code video. The agent chose the examples, colors, layout and controls freely.

The selective policy worked in this run: one animation followed a specific
sampling misconception, and one followed an explicit request about broadcasting.
The tutor reused the sampling artifact for the next check. It explained gradient
signs and regularization with short numerical comparisons rather than producing
more animations.

There is still noticeable tutor latency and some unnecessary conversational
handoffs. This is a promising interaction pattern, not an instant course or a
globally enabled production feature.

## Actual timing

| Measurement | Observed result |
| --- | ---: |
| Accumulated tutor-turn waiting, including tools and completion polling | **19 min 37.7 s** |
| Median completed turn without a new animation | **38.0 s** |
| 90th percentile without a new animation | 64.0 s |
| Range without a new animation | 8.9–73.9 s |
| Median first text where instrumented | 18.5 s, across 26 of 27 turns |
| Full simulated session wall clock | **58 min 48.3 s** |
| Time outside tutor turns | 39 min 10.6 s |
| Persisted provider responses | **61**, median 2 per turn |
| Turns with at most 3 provider responses | 21 of 27 |
| Delivered animations / production attempts | 2 / 3 |

The wall clock runs from 00:07:02.554 to 01:05:50.844 UTC. Outside-turn time
includes writing learner code, Python executions, inspecting output, debugging,
report preparation and operator pauses. It is **not** a measured human reading
or learning time. The report and publication work after the last tutor reply is
outside this session duration.

First text is not necessarily the first useful explanation: it may be a short
prelude before another tool operation. Full-turn times are the more conservative
wait measurement. The automatic prober-to-teacher handoff bypassed the diagnostic
wrapper, so its **57 instrumented requests undercounted** the total. Persisted
provider usage and the per-turn message counts both reconcile to **61**.

Provider metadata records 114,838 uncached input tokens, 4,056,192 cache-read
tokens and 37,076 output tokens across the course. These are cumulative request
totals with repeated context, not unique course content or a measured invoice.
The recorded input context grew from 14,273 tokens on the first provider call to
111,316 on the last. This identifies a useful context-management experiment, but
does not establish how much latency context reduction would save.

## Where the visuals helped

| Intervention | Reason | Follow-up evidence | Artifact ready / full turn |
| --- | --- | --- | --- |
| Same tickets, different next row | The learner confused replacement within a distribution with keeping the conditioning row fixed. | Correctly predicted that after `ava`, stop, `v` and `m` are all possible; explained that tickets remain while the current character selects the row. Then implemented the generator. | **95.4 s / 107.4 s**, including an unnecessary repair |
| Same row totals, two ways to broadcast | The learner proposed `N / N.sum(1)` and explicitly requested help picturing denominator alignment. | Switched between flat and column-shaped denominators, then implemented `keepdim=True` normalization and explained why a square matrix can silently compute the wrong result. | **51.9 s / 76.9 s**, accepted on the first submission |

The accepted documents were **4,888 and 4,143 bytes**. Compilation and actual
phone/desktop display-and-control checks took **2.72 and 2.93 seconds**. They
needed no MP4 export, audio generation or separate authoring agent.

The sampling visual shows two illustrative runs, clearly labeled as examples,
using unchanged tickets from `ava` and `amy`. The broadcasting visual exposes the
wrong denominator directly: `6 / 4 = 1.5` in flat mode, versus `6 / 12 = 0.5` in
column mode. Independent button checks confirmed all three corrected row sums
equal one. Phone screenshots and actual delayed motion were inspected.

These successful simulated follow-ups demonstrate a coherent teaching sequence.
They do not establish that either visual improved a real person's learning.

## Completed model and transfer evidence

The tutor prepared the official pinned names dataset: 32,033 observations,
29,494 distinct spellings and 228,146 transitions including stops. Repeated
observations were preserved. The evaluation split kept spellings disjoint:
25,640 training entries, 3,196 validation entries and 3,197 test entries.

The learner implemented the full forward pass, negative log-likelihood,
autograd update and training loop. Grouping repeated pairs into a 27×27 count
matrix preserved the direct loss over all 182,666 training decisions. The
500-step grouped training loop took **0.072 seconds** in one observed execution;
this is not a general PyTorch performance benchmark.

| Frozen model | Training NLL | Validation NLL | Test NLL |
| --- | ---: | ---: | ---: |
| Uniform | 3.295837 | 3.295837 | 3.295837 |
| Counts, alpha 0.5 | 2.453967 | 2.456946 | **2.458227** |
| Neural, 500 steps, learning rate 50, L2 strength 0 | 2.456706 | 2.458467 | **2.460050** |

All scores are mean natural-log loss per next-symbol decision. Smoothing was
selected on validation from seven settings; neural L2 strength was selected
from four settings using plain validation NLL. Both fitted tables were frozen
before the final comparison on the same 22,679 test decisions. The small test
difference is an observed result on this split, not a broad model ranking.

The initial exploratory count model had used the whole dataset before these
splits were introduced. The final fits used training observations only and test
scores were not used for tuning, but this was not a corpus never previously
encountered during exploration. A cleaner future experimental protocol should
reserve the splits before the first exploratory fit.

The independent final task was to invent two different datasets with identical
bigram evidence. The learner chose:

```text
A: cat, dan
B: can, dat
```

The complete count matrices were exactly equal. The predicted fraction of
samples from the other corpus was 50%; actual sampling gave **501 / 1,000**.
The learner explained why more gradient steps cannot recover the lost
initial–ending association, while contexts `ca` and `da` can distinguish it.
This exercised transfer beyond repeating the earlier names example.

## Failures and remaining friction

1. **Preliminary adapter failure, excluded from valid-course timing.** The first
   diagnostic run lost Code Lab tool contributions after its automatic handoff.
   It used five tutor turns, 14 provider responses and 163.4 seconds of tutor
   waiting. The adapter now restores the real host contributions and checks that
   both Code Lab tools are present. The fresh v2 run then completed normally.
   This was a harness error, not evidence that the production tutor lacks an editor.
2. **False static-animation rejection, included in the valid run.** The original
   sampling draft paused for 3.6 seconds between meaningful steps. A much shorter
   screenshot window rejected it, triggering about 40 seconds of extra authoring.
   Motion observations are now informational; syntax, visible content, overflow,
   browser errors and a working control still gate delivery. The exact rejected
   draft passed unchanged in **2.74 seconds**, and an independent check confirmed
   its automatic `a → v` transition. The whole course was not rerun with the fix.
3. **Extra continuation turns.** Several passing submissions ended with a topic
   introduction but no next exercise. The learner had to ask to continue. Those
   turns remain in the measurements. Opening the next appropriate task with the
   feedback is a concrete next latency experiment.
4. **Verbosity and presentation.** Some feedback and the final recap were long.
   One response briefly concatenated two generated names, then explicitly
   corrected them. Numeric execution evidence was retained instead of trusting
   the rendered sample list alone.

The remaining wait is dominated by tutor generation and tool exchanges, not
browser validation or the small model's training. The course made 14 transcript
lookups and 15 tutor Python calls. Chapter-level source reuse, shorter feedback,
combining the next exercise with feedback and bounded context are sensible next
experiments; no latency improvement from those changes is claimed here.

## Verification and integration scope

- 15 browser/boilerplate tests passed, with the slow-playback regression actually
  executed rather than skipped. Standalone TypeScript checking passed.
- 64 chat-flow/plugin-agent checks passed. The valid journey also exercised real
  Python execution, normal coding grading and native question-answer construction.
- Failed-code retries were **not** exercised by this successful-submission run;
  injected-factory retry gating remains a separate integration case to test.
- The original positional lesson retained SHA-256
  `a92335e4ee10a4418f10188ccc58cc9305fe79062dc9f71353567e3834b66891`.
- Only the finished demos were delivered to a separate review chat. Simulated
  answers, grading and learner progress were not imported into the user's profile.
- Live display checks passed for the standalone walkthrough and both real app
  artifacts at desktop and phone sizes: automatic sampling motion, touch-sized
  controls, the broadcast calculation switch, no browser errors and exact HTML
  preservation through the app API. The checker selected the named iframe,
  because the app can retain another demo in its panel. Publication-checkout tests
  also passed after supplying its otherwise missing parent dependencies.
- The previous positional artifact passed actual Evolve Brain Android 17 playback,
  touch, restart and reopen checks. This trial's new documents were checked in
  Chromium at phone and desktop sizes, not retested on an Android device.
- No default tutor prompt, production tool registry or Android player was changed.
  The selective tool remains an experimental additive contribution. The local
  Makemore/course tooling used by this test is a prerequisite, not bundled as
  unrelated core changes in this experiment's publication.

The [sanitized archive](journey/archive/makemore-v2/index.html) contains the
actual visual artifacts, original visible tutor text, chosen learner answers,
[timing data](journey/archive/makemore-v2/metrics.json),
[Python execution evidence](journey/archive/makemore-v2/python-evidence.json)
and [failure accounting](journey/archive/makemore-v2/failure-accounting.json).
It excludes raw model thinking, hidden grading fixtures and reference solutions.

Local review: [course walkthrough](http://localhost:44762/journey/makemore-v2/)
and [demo-only LearnHarness chat](http://localhost:3480/chat/chat_my0v19g0_134b3d3b).
The existing ports remain unchanged.
