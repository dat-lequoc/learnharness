# Same word, different spot — 3D revision review

The revised film is 71.467 s (2,144 frames at 30 fps), 1920 × 1080. `video.mp4` is H.264/AAC, `video.webm` is VP9/Opus (71.474 s including container padding), and `captions.vtt` is the external English subtitle track. Open `index.html` with the media next to it. The watch page includes a transcript, downloads, scene jumps and a 0.65× replay of the last word swap. The unchanged narration still follows the action. No coding exercise or quiz is in the film.

## What changed

- The park and runners now use Three.js WebGL geometry, not flat artwork. A perspective camera follows an orange cat and blue dog through a hairpin. The cutaway uses the same articulated models through an orthographic camera. The peeking cat reuses the head rig. The sentence sits above the park viewport. The numbers and explanatory typography are still SVG.
- The four position pairs remain at fixed coordinates. Instead of intersecting the middle word, the orange word and both numbers lift together, traverse above it, then settle. The other word travels in its own lower lane. The slot outline changes emphasis; the digits do not translate. No answers were added to the unfinished exercise.

## Checks on this revision

- `npm run typecheck` and all five tests passed. Tests cover 409 planted-paw comparisons, the clearance of the moving groups over the exchange at 1 ms increments, caption formatting and validation. A first pass found a narrow 10 px gap near the position boxes. After repositioning, the minimum conservative layout gap is 15 px, and the orange group clears the top of the middle tile by at least 26 px while passing over it, allowing for the shadow.
- Rendered preview frames at multiple gait phases, through the turn, during the peek, the miniature run and the word swap. Both final files fully decoded. Inspected the encoded MP4 at overview times, including the toy addition, actual token 257 examples and final illustration, and ordered motion samples of the reversal and swap. Also reviewed contact sheets covering the 48 consecutive pictures from 2.00 to 3.57 s, and all 73 consecutive pictures from 48.70 through 51.10 s. The miniature runners enter and leave the frame intentionally.
- For both encodes, `qa/v2/scan.mjs` checked decoded frames 1461–1533 inclusive at full resolution. The color mask for the orange pair never entered the central tile. Its detectable fill stayed at least 31 px above the tile while crossing, including frame 1493 (49.767 s). The eight green numbers' detected glyph bounds stayed unchanged. The measured edges of the green fills and the center word fluctuated at most one pixel due to filtering and contrast. The mask measurement is separate from the more conservative layout test. The scan uses explicit frame indices and excludes the animated outer highlight from the position measurement.
- Verified all 36 caption cues are non-overlapping, match the transcript after number normalization, and end within the film. The browser loaded captions and advanced through playback and seeks with the MP4 over loopback and with the WebM selected locally. Checked the slow replay and normal-speed reset. Reviewed desktop and narrow (390 × 844) browser views at 49.77 seconds. No label was covered by the player controls in those samples.
- Measured non-silent audio in all 19 narration sections, about −18.2 LUFS integrated for each export. The audio envelope's closest match to the original mix was at zero offset at 10 ms resolution. These are signal and timing checks, not a listening review.

## Remaining limits

- The stylized limbs and linked tails have visible joins in close-up. The turn is a designed gait, not a physics simulation. Detailed limb positions are easiest to see in the opening rather than the small orthographic insert.
- The moving number pair is compact during the crossing, particularly on a portrait phone. Use landscape/full screen or the slow-replay button. The closing ribbons illustrate vector width and differences, not exact model weights.
- The inspection used extracted frames, contact sheets, automated checks and browser playback samples, not continuous human viewing or listening. Pronunciation, subjective audio quality and word-by-word sync are not certified. Captions use phrase timings. Browser testing used headless Chromium, not physical phones.

Source, plan and evidence remain in the trial project: `src/park/`, `src/Chase.tsx`, `src/swap.ts`, `plan.md`, `narration.txt`, and `qa/v2/`. No deployment was performed.
