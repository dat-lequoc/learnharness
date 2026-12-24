# Lightweight browser explanations

This alternative produces a self-contained HTML animation for the existing
LearnHarness demo card and Evolve Brain Android reader. It avoids narration
generation, Remotion rendering and video encoding. The agent writes all visuals
and interaction; there is no visual template, palette or storyboard grammar.

`produceAnimation({title, html, probe}, {directory, executablePath})` checks inline
JavaScript syntax without executing it on the server, then runs the document in
an opaque-origin browser frame at phone and desktop sizes. It requires visible
content, no horizontal overflow or browser errors, and a real interaction probe
returning true. Pixel changes during the short sample are recorded, but a quiet
sample does not reject a working animation with a longer reading pause. It returns the
existing `{title, html, tested: true, notes}` demo payload. Syntax validation is
not TypeScript checking, a security proof or a learning-effectiveness test.

Supply a complete HTML document, inline CSS and classic JavaScript. External
scripts, module imports, runtime network dependencies and storage are not part
of this lightweight format. Rich modular Three.js authoring remains available
through the separate video path. The author chooses the labels and controls.

Install the parent repository dependencies. `CHROME_PATH` selects the verification
browser. To reproduce the real saved-lesson trial using its existing configured
Codex provider, run from the LearnHarness root:

```sh
trial_id=positional-browser-new
export LH_DATA_DIR="$PWD/experiments/video-boilerplate/out/browser/$trial_id/data"
export CHROME_PATH=/path/to/chromium
node --import tsx experiments/video-boilerplate/browser/live.mjs "$trial_id"
```

The source lesson must match the verified fixture. The driver uses an isolated
chat, preserves SDK policy/tool messages and allows up to three model requests.
It writes `index.html`, `demo-result.json`, `artifact-message.json` and timing
evidence. It does not register a new default tutor tool or overwrite the source
lesson. A host adapter can deliver the returned demo result using the existing
`buildSubagentSteer` contract; clients need no new artifact renderer.

The [first measured trial](../BROWSER-TRIAL.md) produced its artifact in 51.3 seconds
and finished in 57.2 seconds using two Astra calls. It was then delivered into an
actual LearnHarness session and checked in Evolve Brain on Android 17.

The subsequent [Makemore journey](../JOURNEY-TRIAL.md) tests selective use inside
a full learning sequence: ordinary text and diagrams first, with a new playable
artifact only for a concrete sticking point or an explicit request. Its original
slow draft exposed the short-motion-sample false rejection described above.

The [production implementation](../../../docs/browser-explanations.md) now lives
in `src/agent/browser-animation/` and the existing demo job pipeline. This directory
retains the original experimental adapter for reproducing its measurements.
