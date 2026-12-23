export const capabilityInstruction = 'For this explicit video request, load_video_production provides an empty authoring workspace and production utilities. Use your normal read/write/edit/bash tools to author original React/Remotion source, render it, and inspect the actual export with inspect_video_export. The agent owns the narrative and visual design; there is no scene template or storyboard grammar. Preserve the learner’s unfinished exercise.';

export function productionGuide({workspace, facts, evidence, readme, instructions}) {
  return `VIDEO AUTHORING WORKSPACE\n${workspace}

This workspace is an independent copy of the empty boilerplate. Make all authoring changes here. Use absolute file paths with read/write/edit and pass this workdir to bash. The installed dependencies are already available. The original chat, app, boilerplate and earlier experiments are outside the authoring scope. The user's request authorizes creative decisions; do not ask for approval of a palette, layout, scene plan or motion treatment.

Develop a natural visual explanation, with a clear causal story and motion that actually demonstrates the idea. Choose all examples, scene organization, typography, color, framing and pacing yourself. Avoid treating the list of verified facts as a mandatory sequence of dense slides. This is a general explainer, not a line-by-line coding video. Plan rigorously, then implement modular source. Keep any unanswered implementation exercise unanswered. The user's repository rule specifically requires real Three.js/WebGL geometry for simulations, scenery and moving characters, including cartoon animals: do not substitute flat SVG/Canvas characters. Use detailed modular geometry and frame-driven kinematics. Ordinary text, vector diagrams and number annotations may use SVG/React. Do not place a large headline across a 3D scene's subject; keep its annotations unobtrusive. Ground claims in supplied evidence rather than inventing page references.

Deliver a narrated 1920×1080 MP4 at out/video.mp4, external captions at out/captions.vtt, and a watch page at out/index.html. The watch page should play the actual export and provide a download link. These paths are an output interface, not a visual design. Also provide a WebM fallback for this host's Chromium, which cannot play H.264/AAC: FFmpeg can transcode your MP4 to VP9/Opus after rendering. Keep the rendered MP4 too. Leave the narration text and authoring plan in the workspace so an independent reviewer can check source fidelity and synchronization.

For narration, an existing Kokoro service is available through KOKORO_SOCKET. The audio utility accepts plain-text files; probe the actual duration before setting animation timing. You can use any segmentation you judge effective. The service's current voice is an environment provision, not a required creative template. Use Remotion Audio/staticFile for local public assets; regular CSS keyframes, wall-clock timers, and useFrame-driven Three.js animation do not advance deterministically during export. Use useCurrentFrame. For genuine 3D scenes use Three.js/WebGL and modular geometry/state/camera code. The repository's 3D rule does not force an ordinary diagram or typography into a 3D card layout.

Run typecheck, render representative frames and fix real errors before the full export. Use inspect_video_export on the encoded MP4 for both overview times and at least one short motion interval, then revise if necessary. It returns actual frames and media metadata. It does not listen to narration. Do not claim a listening review or continuous playback based on stills. Write an honest review at out/review.md, covering what you checked and any remaining weaknesses. A later independent browser and video review will test the actual media.

PROJECT INSTRUCTIONS\n${instructions}

PRODUCTION COMMANDS\n${readme}

VERIFIED LESSON CONTEXT (facts and evidence, not required scene content)\n${JSON.stringify({facts,evidence},null,2)}`;
}
