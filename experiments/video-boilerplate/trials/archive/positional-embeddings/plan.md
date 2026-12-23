# Same word, different spot • 3D revision

**Purpose.** Show what a learned absolute positional embedding does in a GPT-2 style model. The viewer already knows how a token selects a row. The test case is the same token at two locations, not a code solution. There is no code, assessment or exercise answer in the film. The source for timing is the 19 measured voice segments in `narration.txt` and `src/cues.json`. The existing narration is retained.

## Visual sequence

- **0–7.7 s** — A ginger tabby and a blue puppy run through an orchard. The camera tracks them down a path, around a hairpin and back the other way. In the cream strip above the WebGL viewport, two words swap. The leader is now the pursuer. The story uses a word as one illustrative token; it does not claim this sentence is a literal GPT-2 tokenization.
- **7.7–23.2 s** — The sentence separates into four tiles. The same 3D tabby head peeks up behind “cats.” Two orange numbers hang from the tile and follow it when the word moves. Its identity has not changed. Where is its position recorded?
- **23.2–40.0 s** — Four fixed green number pairs appear, one for each position. Highlight the leftmost spot, position 0, then move to position 1. Magnify the distinction between the label 1 and the values stored for it. All these small numbers are illustrative, not measurements of the trained model.
- **40.0–46.4 s** — Illuminate corresponding components one column at a time, combining two two-number lists into another two-number list. The arithmetic uses the supplied example.
- **46.4–57.1 s** — The 3D runners cross the otherwise empty upper margin in an orthographic cutaway. After they leave, lift the word and both orange numbers together; lower the dog tile. From 49.39 to 50.43 s slide them horizontally along separate lanes, then settle by 50.92 s. The middle word stays at the same size and location; all four green pairs stay fixed. Compare the two purple results for “cats.”
- **57.1–71.47 s** — Return to the actual training batch. In the supplied third and fourth examples (indices 2 and 3) token 257 is at position 2 and position 3. The shared token lookup matches; the position-aware inputs differ. Two ribbons of 256 marks illustrate the width of each resulting vector, not its literal values. The toy word “cats” is not identified with token 257.

## Implementation

`src/Chase.tsx` mounts three dedicated Three.js WebGL views. No sprites, scene textures or character SVGs. Poses use the requested Remotion frame, never a wall-clock tick. `src/park/solids.ts` provides reusable geometry and materials. `head.ts` builds the face, animated eyelids/eyes, jaw, brows, ear rigs, muzzle, whiskers, markings and tongue. `animal.ts` supplies each spine, neck, articulated quadruped, toes, elbow/stifle solves, hocks and linked tail. `gait.ts` relates the two stride lengths to arc length; paw targets remain stationary in world coordinates during stance and swing around the turn. `landscape.ts` builds the lane, markers, fence, bushes, trees, flowers, fruit, hills and clouds as geometry. `view.ts` handles perspective tracking, orthographic inserts, hemisphere fill, directional key, rim and projected shadows. The turning animals use the same path translated laterally. This is stylized animation, not a dynamics simulator.

`src/WordStage.tsx`, `src/art.tsx`, `src/swap.ts` and `src/Batch.tsx` are the separate educational typography, numbers, timing and diagram layer. Narration/pauses, chapter buttons and captions are keyed to the same audio master. Sources: Raschka's discussion of token embeddings and position information in *Build a Large Language Model (From Scratch)*; the supplied checked batch, vector dimensions and two-number example. There are no claims about unrelated position encoding methods.

## Review targets

Check contact points, multiple poses around the turn, cutaway geometry, the peeking head, and the complete later swap including frame 1493. Check the numerical clearances analytically and on decoded images. Inspect actual final media, caption coverage and the responsive local player. Keep listening and learning-effectiveness limitations distinct from technical verification. All files are local to this trial.
