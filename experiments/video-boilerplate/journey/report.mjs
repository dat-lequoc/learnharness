// Export only learner-visible text and aggregate measurements. Never copy the
// raw chat, event log, tool arguments, hidden grading fixtures or model thinking.
import fs from 'node:fs/promises';
import path from 'node:path';

const [id, destination] = process.argv.slice(2);
if (!id || !/^[a-z0-9-]+$/.test(id) || !destination) {
  throw new Error('Usage: node journey/report.mjs RUN_ID OUTPUT_DIRECTORY');
}
const run = path.resolve(import.meta.dirname, '../out/journey', id);
const output = path.resolve(destination);
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const state = await read(path.join(run, 'state.json'));
const chat = await read(path.join(run, 'data/chats', state.chatId + '.json'));
const steps = state.steps;
if (steps.some(step => !Number.isFinite(step.seconds) || step.error)) {
  throw new Error('Finish or explicitly account for unfinished/failed lesson turns before exporting.');
}
const sum = items => items.reduce((a, b) => a + b, 0);
const round = number => Math.round(number * 1000) / 1000;
const distribution = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const quantile = p => {
    const at = (sorted.length - 1) * p;
    return sorted[Math.floor(at)] + (sorted[Math.ceil(at)] - sorted[Math.floor(at)]) * (at % 1);
  };
  return sorted.length ? {count: sorted.length, total: round(sum(sorted)), min: round(sorted[0]), median: round(quantile(.5)), p90: round(quantile(.9)), max: round(sorted.at(-1))} : {count: 0};
};
const assistant = chat.messages.filter(message => message.role === 'assistant');
const measured = assistant.filter(message => message.usage?.totalTokens > 0);
const tools = {};
for (const message of assistant) {
  for (const part of message.content) {
    if (part.type === 'toolCall') tools[part.name] = (tools[part.name] ?? 0) + 1;
  }
}
const animatedSteps = new Set(state.animations.map(animation => animation.step));
const elapsed = steps.at(-1).endedAtSeconds - steps[0].startedAtSeconds;
const totals = Object.fromEntries(['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'].map(key => [key, sum(measured.map(message => message.usage[key] ?? 0))]));
const metrics = {
  id, simulatedLearner: true, model: state.model, thinkingLevel: state.thinkingLevel,
  startedAt: new Date(Date.parse(state.startedAt) + steps[0].startedAtSeconds * 1000).toISOString(),
  endedAt: new Date(Date.parse(state.startedAt) + steps.at(-1).endedAtSeconds * 1000).toISOString(),
  learningTurns: steps.length,
  completedCodingSubmissions: steps.filter(step => step.input.type === 'plugin-question-answer').length,
  ordinaryQuestionSubmissions: steps.filter(step => step.input.type === 'answer').length,
  animationAttempts: state.animations.length,
  deliveredAnimations: state.animations.filter(animation => animation.ok).length,
  allTurnsSeconds: distribution(steps.map(step => step.seconds)),
  turnsWithoutAnimationSeconds: distribution(steps.filter(step => !animatedSteps.has(step.number)).map(step => step.seconds)),
  turnsWithAnimationSeconds: distribution(steps.filter(step => animatedSteps.has(step.number)).map(step => step.seconds)),
  firstTextSeconds: distribution(steps.filter(step => step.firstTextAtSeconds != null).map(step => step.firstTextAtSeconds - step.startedAtSeconds)),
  simulatedWallClockSeconds: round(elapsed),
  outsideTutorTurnSeconds: round(elapsed - sum(steps.map(step => step.seconds))),
  instrumentedModelRequests: state.requests.length,
  persistedProviderResponses: measured.length,
  assistantMessagesWithoutUsage: assistant.length - measured.length,
  summedStepAssistantMessages: sum(steps.map(step => step.assistantMessages)),
  modelCallsPerTurn: distribution(steps.map(step => step.assistantMessages)),
  usage: totals, tools,
  caveats: [
    'Operator simulation; neither human completion time nor retention was measured.',
    'Outside-turn time includes coding, tool execution, inspection, debugging, reporting and operator pauses.',
    'The automatic opening handoff bypasses wrapper counters; persisted provider responses reconcile the count.',
    'The slow-animation checker was corrected during this run; the entire course was not rerun after that fix.',
    'First-text timing is available only for instrumented responses and is not necessarily first useful explanation.',
    'Successful Code Lab grading and conceptual feedback were exercised; failed-code retry behavior was not.',
    'No production animation-tool registration or simulated user learning progress was deployed.',
  ],
};
const transcript = steps.map(step => ({
  turn: step.number,
  seconds: round(step.seconds),
  modelCalls: step.assistantMessages,
  inputType: step.input.type,
  learner: step.input.type === 'text' ? step.input.text
    : step.input.type === 'plugin-question-answer' ? step.input.answer : step.input.answer,
  learnerExplanation: step.input.type === 'plugin-question-answer' ? step.input.thinking : undefined,
  tutor: step.visible.text,
  codingExercise: step.visible.pendingPlugin?.input?.question,
  questions: step.visible.questions.map(question => ({tool: question.tool, question: question.input?.question, options: question.input?.options})),
}));
// Ordinary graded answers can carry private grading metadata. Preserve only
// fields submitted by the simulated learner, not the grading envelope.
for (const turn of transcript) {
  if (turn.inputType === 'answer') {
    const answer = turn.learner;
    turn.learner = typeof answer === 'string' ? answer : {
      answers: answer?.answers, dontKnow: answer?.dontKnow,
    };
    turn.learnerExplanation = answer?.thinking;
  }
}
await fs.mkdir(output, {recursive: true});
const animations = [];
for (const receipt of state.animations.filter(animation => animation.ok)) {
  const target = path.join(output, 'animations', String(receipt.index));
  await fs.mkdir(target, {recursive: true});
  for (const file of ['index.html', 'verification.json', 'phone-start.png', 'phone-moving.png', 'desktop-start.png', 'desktop-moving.png']) {
    await fs.copyFile(path.join(run, 'animations', String(receipt.index), file), path.join(target, file));
  }
  const step = steps.find(step => step.number === receipt.step);
  animations.push({index: receipt.index, turn: receipt.step, title: receipt.title, artifactReadySeconds: round(receipt.readyAtSeconds - step.startedAtSeconds), verificationSeconds: round(receipt.checks.seconds), bytes: receipt.checks.bytes, sha256: receipt.checks.sha256});
}
await fs.writeFile(path.join(output, 'metrics.json'), JSON.stringify({...metrics, animations}, null, 2));
await fs.writeFile(path.join(output, 'transcript.json'), JSON.stringify(transcript, null, 2));
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const minutes = seconds => (seconds / 60).toFixed(1) + ' min';
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Makemore: selective visual trial</title><style>
*{box-sizing:border-box}body{margin:0;background:#f8fafc;color:#172538;font:16px/1.6 system-ui,sans-serif}main{max-width:1000px;margin:auto;padding:24px}h1{font-size:1.8rem}h2{margin-top:2rem;font-size:1.3rem}a{color:#075f91}table{width:100%;border-collapse:collapse}td,th{text-align:left;border-bottom:1px solid #ccd6df;padding:10px}aside{background:#e8eff6;padding:16px;border-radius:8px}iframe{width:100%;height:800px;border:1px solid #ccd6df;background:white}details{border-top:1px solid #ccd6df;padding:12px 0}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.65 system-ui,sans-serif}code{font-family:ui-monospace,monospace}.bar{display:inline-block;background:#518ba6;height:8px;vertical-align:middle;max-width:70%}small{color:#445971}.table-wrap{overflow:auto}@media(max-width:500px){main{padding:14px}iframe{height:780px}}
</style></head><body><main><h1>Makemore from scratch: text first, visuals when useful</h1>
<aside>This is a <strong>simulated learner</strong> working through the real tutor, Code Lab, Python execution and grading. It measures the software workflow, not human learning time. The run is isolated from your learning history.</aside>
<p>Scope: bigram pairs → counts → sampling → broadcasting → loss → held-out smoothing → one-hot inputs → softmax → gradient training → model comparison and transfer. The authoring agent chose each visual freely; no lesson template or palette was supplied.</p>
<h2>Measured waiting</h2><div class="table-wrap"><table><tr><th>Measure</th><th>Observed</th></tr><tr><td>Tutor turns / delivered visuals</td><td>${steps.length} / ${animations.length}</td></tr><tr><td>Accumulated tutor and tool waiting</td><td>${minutes(metrics.allTurnsSeconds.total)}</td></tr><tr><td>Median turn without a new visual</td><td>${metrics.turnsWithoutAnimationSeconds.median.toFixed(1)} s</td></tr><tr><td>Full simulated session, including operator work</td><td>${minutes(elapsed)}</td></tr><tr><td>Persisted provider responses</td><td>${measured.length}</td></tr></table></div>
<p>The first visual required an unnecessary repair because the checker mistook a reading pause for a static animation. That cost is retained. The original draft later passed unchanged after the checker fix. These are observed timings, not a forecast for an optimized course.</p>
<h2>The visual interventions</h2>${animations.map(animation => `<section><h3>${escape(animation.title)}</h3><p>Turn ${animation.turn}. Ready after ${animation.artifactReadySeconds.toFixed(1)} s; compilation/display checks took ${animation.verificationSeconds.toFixed(2)} s. <a href="animations/${animation.index}/index.html">Open the actual animation</a>.</p><iframe title="${escape(animation.title)}" src="animations/${animation.index}/index.html" sandbox="allow-scripts" loading="lazy"></iframe></section>`).join('')}
<h2>Actual lesson turns</h2><p>Expand a turn to inspect the learner submission and tutor's original Markdown. <a href="transcript.json">Download the sanitized transcript</a> or <a href="metrics.json">timing evidence</a>. Hidden reference answers, private model reasoning and raw tool logs are excluded.</p>
${transcript.map(turn => `<details><summary>Turn ${turn.turn} · ${turn.seconds.toFixed(1)} s · ${turn.modelCalls} model calls <span class="bar" style="width:${Math.min(100, turn.seconds / metrics.allTurnsSeconds.max * 100)}px"></span></summary><h3>Simulated learner</h3><pre>${escape(typeof turn.learner === 'string' ? turn.learner : JSON.stringify(turn.learner, null, 2))}</pre>${turn.learnerExplanation ? `<p>${escape(turn.learnerExplanation)}</p>` : ''}<h3>Tutor</h3><pre>${escape(turn.tutor.join('\n\n'))}</pre>${turn.codingExercise ? `<p><strong>Next coding task:</strong> ${escape(turn.codingExercise)}</p>` : ''}${turn.questions.map(q => `<p><strong>Check:</strong> ${escape(q.question)}</p>`).join('')}</details>`).join('')}
<h2>Limits</h2><ul>${metrics.caveats.map(note => `<li>${escape(note)}</li>`).join('')}</ul><p>The lightweight player path was previously tested in Evolve Brain on Android 17 with the positional-embedding artifact. These Makemore artifacts were tested at phone and desktop sizes in Chromium; that is not a new Android device test.</p></main></body></html>`;
await fs.writeFile(path.join(output, 'index.html'), html.replace(/[ \t]+$/gm, ''));
console.log(JSON.stringify({output, learningTurns: metrics.learningTurns, deliveredAnimations: animations.length, tutorSeconds: metrics.allTurnsSeconds.total, providerResponses: measured.length}));
