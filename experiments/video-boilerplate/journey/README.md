# Selective-visual learning journey

This diagnostic drives a new Makemore lesson through the real chat handler,
teacher/prober prompts, question grading and persistent Python Code Lab. It adds
the lightweight `submit_animation` tool through the additive contribution seam.
The normal coding/question tools stay present; a guard rejects a teacher request
if that adapter loses them. The original user's lessons are not replayed or edited.

Text, tables and inline diagrams are the default. An animation is optional when
requested or when it addresses a specific important difficulty. There is no visual
quota, prescribed scene, palette or compulsory animation at a particular chapter.
The learner should use an artifact for a prediction or transfer and reuse it on
follow-ups. The normal production registry is not changed by this experiment.

The outer test operator plays a **simulated learner**. It chooses answers before
the ordinary UI grading helper builds submissions. The learner-facing diagnostic
view removes hidden test code and model solutions. Deliberate mistakes exercise
feedback paths; a completed simulated walkthrough is not evidence that a human
learned the course or would finish in the same time.

Run the worker from the repository root with a fresh ID, isolated `LH_DATA_DIR`,
the existing configured Astra provider and `CHROME_PATH`. It uses a file command
queue, so it does not start another server or change application ports:

```sh
trial_id=makemore-new
export LH_DATA_DIR="$PWD/experiments/video-boilerplate/out/journey/$trial_id/data"
node --import tsx experiments/video-boilerplate/journey/worker.mjs "$trial_id"
```

Write numbered JSON files under `out/journey/<id>/commands/`. `submit` takes the
normal chat `input`; `plugin` forwards a Code Lab operation with the owned chat
ID; `state` returns a sanitized learner view; `stop` ends the worker. Responses,
timings and public event data are written alongside the queue. `answer.mjs` accepts
an already-chosen values/text JSON file and constructs the same ordinary question
answer as the UI. It never selects an answer from hidden grading metadata.

Measure tutor/tool waiting separately from operator reading, coding and inspection
time. The prober's automatic teacher handoff uses the normal factory, so wrapper
request counters alone undercount the opening turn; reconcile them with persisted
provider-usage-bearing assistant messages. Keep failed adapter attempts and their
costs separate from a valid teaching run. Native display verification and genuine
human retention testing remain distinct from this workflow test.

After the final lesson response, stop the worker and export a reviewable record:

```sh
node journey/report.mjs makemore-v2 out/journey-review/makemore-v2
```

Run this command from `experiments/video-boilerplate/`. The export contains only
learner-visible text, submitted answers, aggregate usage/timing and the delivered
animations. It excludes raw chat/event logs, model thinking, hidden tests and
reference answers. It does not import simulated progress into the user's profile.
The existing output server can show the review without another application port.

When explicitly asked to make the samples available in the app, run from the
repository root with the destination app profile (not the isolated `LH_DATA_DIR`):

```sh
node --import tsx experiments/video-boilerplate/journey/deliver.mjs makemore-v2
```

This creates one clearly labeled review chat containing only the verified demo
markers. It refuses duplicate delivery. It does not invent provider usage or
copy the simulated lesson's answers, grading or learning tree.

The measured trial used the local LearnHarness checkout's existing Makemore
lecture/dataset support and built Python Code Lab plugin, plus its configured
provider. This experiment does not package those unrelated local core changes or
install PyTorch/provider credentials. A clean checkout must supply the equivalent
course tooling and runtime before replaying the worker. The archived artifacts
and review are standalone; rerunning the tutor is a separate integration task.

See [the completed trial report](../JOURNEY-TRIAL.md) for results, failed-attempt
accounting and the difference between software waiting and learning time.

For the integrated production tool, launch a fresh run with `--native`. This uses
the ordinary agent factory, plugin discovery, retry gating and job delivery;
it does not inject `journeyGuide`, `submit_animation` or the diagnostic factory.
`modelRequests` is reconciled from actual persisted provider responses, and
`nativeJobs`/`native-artifacts` record the existing job pipeline. Keep comparisons
between this mode and the historical adapter explicit. The historical
`report.mjs` exporter is for the original adapter's archive structure.

See [production verification](../../../docs/browser-explanations.md) and the
[native integration archive](archive/native-integration/index.html).
