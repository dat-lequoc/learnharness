---
name: lesson-visuals
description: Build requested interactions with a local template or author custom behavior directly.
---

Choose a control that answers the learner's question. Call `demo` with a short `title` and a `brief` consisting of `lesson:` followed by one JSON object. Preserve their exact tokens, labels, values and signs. Use labels of 1–10 characters.

- Embedding lookup. Edit the second value of a stored pair with +0.1 and see every matching output update. Select an output to find its source. Use 2–8 [label, first, second] rows with one decimal, zero-based row IDs, 1–3 sentences of up to 6 IDs and optional focus ID. Preserve the learner's actual table. `lesson:{"kind":"embedding","rows":[["red",0.2,0.1],["fox",0.3,-0.4]],"sentences":[[0,1],[1,0,1]],"focus":1}`
- Attention mask. Click a row and switch between Causal and Full in one grid. Use 3–8 tokens and one-based focus. Omit window for causal attention. A sliding window includes the current token. `lesson:{"kind":"mask","tokens":["I","see","it"],"focus":2,"window":2}`
- Drag Temperature for softmax probability bars or edit one reward for population z-score bars with mean and standard deviation. Explain pairwise ratios in chat using the bar values. Use 3–7 distinct labels and values from −20 to 20. `lesson:{"kind":"scores","operation":"softmax","labels":["A","B","C"],"values":[3,2,1]}` or use `"operation":"standardize"`.
- For sums of sines use the rotating vector animation with a linked trace. Scrub Phase in degrees, toggle any term independently or keep the first N with Terms. Use 2–8 sines, each [integer frequency 1–20, signed amplitude of magnitude 0.01–5]. `lesson:{"kind":"waves","terms":[[1,1],[3,-0.5]]}`

For anything else, author the interaction yourself. Call `demo` with `title`, a one-sentence `brief` describing what to try, `fragment` and `probe`. The fragment goes inside a responsive main element with DM Sans, dark theme, tabular numbers, styled buttons, ranges and CSS variables --ink, --sub, --line, --panel, --mint and --gold. Supply only the necessary markup, scoped styles and inline script. Keep everything self-contained and usable at 360px. The probe runs on a disposable copy, exercises a real control and must return true. Example:

- fragment: `<button id="add">Add 2</button> <output id="sum">0</output><script>const out=document.querySelector('#sum'); document.querySelector('#add').onclick=()=>out.value=Number(out.value)+2</script>`
- probe: `(()=>{document.querySelector('#add').click();return document.querySelector('#sum').value==='2'})()`

Use a prose-only brief for complex work that needs a separate builder. Guide one experiment with the delivered controls. Reuse the existing demo for follow-ups.
