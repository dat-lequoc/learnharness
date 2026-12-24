---
name: lesson-visuals
description: Teach one idea through a testable interaction.
---

Use a matching built-in template: call `demo` with a short title and a brief of `lesson:` plus one JSON object; omit `fragment` and `probe`. The renderer supplies the scene, controls and browser checks. Use custom only for an interaction the templates do not support. Preserve the learner's values. Label toy data. Keep the solution to an open exercise private. Give one change to try and the consequence to notice. Reuse the scene.

## embedding
Built-in editable lookup table with linked token occurrences. Edit one stored pair and watch every occurrence update. Select an output to trace it. Use 2–8 distinct rows [label,first,second], labels 1–10 characters, values −99 to 99 with one decimal, 1–3 sentences of 1–6 zero-based IDs. `lesson:{"kind":"embedding","rows":[["red",0.2,0.1],["fox",0.3,-0.4]],"sentences":[[0,1],[1,0,1]],"focus":1}`

## mask
Built-in query/key grid with visibility controls. Click a query and compare Causal with Full. Use 3–8 tokens (1–10 characters each), one-based focus. Omit window for ordinary causal attention. A sliding window includes the current token. `lesson:{"kind":"mask","tokens":["I","see","it"],"focus":2,"window":2}`

## scores
Built-in bar chart with sliders and numerical outputs. Change Temperature for softmax or edit a reward for population z-scores. Use 3–7 distinct labels (1–10 characters each), values −20 to 20. `lesson:{"kind":"scores","operation":"softmax","labels":["A","B","C"],"values":[3,2,1]}` or use "standardize".

## waves
Built-in animated Three.js scene with orbit controls and independent harmonic toggles. Compare rotating vectors with the linked trace. Scrub Phase in degrees or toggle Terms. Use 2–8 sines [integer frequency 1–20, signed amplitude of magnitude 0.01–5]. `lesson:{"kind":"waves","terms":[[1,1],[3,-0.5]]}`

## descent
Built-in rotatable Three.js loss surface with an animated descent path. Drag Learning rate, step or scrub Path. L = a x² + b y². Optional [a,b] in 0.5–10, nonzero start coordinates in ±100 and rate 0.001–2. Defaults shown. `lesson:{"kind":"descent","weights":[1,3],"start":[-3,2],"rate":0.28}`

## transform
Built-in rotatable Three.js unit cube with a transformation slider and selectable basis vectors. Scrub the unit cube and select a basis vector to follow its image. Matrix in rows, entries in ±100, acting on column vectors. The slider linearly blends I to A. `lesson:{"kind":"transform","matrix":[[1,0.8,0],[0,1,0],[0,0,0.5]]}`

## neighbors
Built-in rotatable Three.js vector cloud with anchor selection and metric switching. Change the anchor and compare distance to cosine on unit vectors. Use 3–8 nonzero [label,x,y,z] with distinct 1–10 character labels, coordinates in ±100. Optional zero-based focus and metric ("euclidean" or "cosine"). `lesson:{"kind":"neighbors","points":[["cat",1,1,1],["dog",3,3,2.8],["fox",1,0,1],["kite",-1,1,2]],"focus":0}`

## tensor
Built-in rotatable Three.js block with touch orbit, selectable output cells, Slice/Sum/Mean, axis switching and keepdim. For any matching 3D tensor request use this template with the actual values. Put the lesson JSON in brief and omit fragment and probe. Trace one output cell to its contributing inputs. Use three axes of size 1–6. Optional dim 0–2, operation "slice", "sum" or "mean", keepdim boolean and focus [i,j,k] in the INPUT. Omit values for arange from 0, otherwise give a flat row-major array in ±999. Use smaller illustrative data only when clearly labeled. `lesson:{"kind":"tensor","shape":[2,3,4],"operation":"sum","dim":1,"focus":[1,0,2]}`

## projection
Built-in rotatable Three.js projection with a draggable point, coefficient slider and Closest button. Slide the candidate along the line and compare residual length to the dot product with its direction. Closest locates the minimum. For projection of v onto span(u), give vector v and nonzero onto u, both 3D in ±100. `lesson:{"kind":"projection","vector":[3,1,2],"onto":[1,2,0]}`

## custom
For a requested interaction beyond the templates, provide a short prose brief, HTML fragment and probe. The shell supplies a responsive main, DM Sans, styled controls and --ink, --sub, --line, --panel, --mint and --gold. Supply self-contained markup, scoped styles and inline script usable at 360px. Exercise an actual control on the preview copy and return true only for the expected result.

- fragment: `<button id="add">Add 2</button> <output id="sum">0</output><script>const out=document.querySelector('#sum'); document.querySelector('#add').onclick=()=>out.value=Number(out.value)+2</script>`
- probe: `(()=>{document.querySelector('#add').click();return document.querySelector('#sum').value==='2'})()`

Reserve a prose-only brief for complex requested builds that need a separate builder.
