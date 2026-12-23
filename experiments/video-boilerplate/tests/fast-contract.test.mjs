import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeSubmission,sourcePath,cueFrames,ModelBudget} from '../fast/contract.mjs';
import {speechKey} from '../fast/media.mjs';

const first=()=>({title:'A concept',files:[{path:'src/Main.tsx',content:'export const Main=()=>null;'}],narration:[{id:'intro',text:'A short explanation.'}]});
test('authoring rejects traversal and production-file replacement',()=>{
  for(const file of ['../outside.ts','/tmp/out.ts','src/a/../../out.ts','src/runtime.tsx','src/Root.tsx','src/.env','src\\outside.ts'])assert.throws(()=>sourcePath(file));
  assert.equal(sourcePath('src/creatures/Body.tsx'),'src/creatures/Body.tsx');
});
test('source repairs retain unchanged narration and allow arbitrary visual modules',()=>{
  const before=mergeSubmission(null,first());
  const after=mergeSubmission(before,{files:[{path:'src/creatures/Body.tsx',content:'export const color="#812ae3";'}]});
  assert.deepEqual(after.narration,before.narration);assert.equal(after.files['src/Main.tsx'],before.files['src/Main.tsx']);
  const voiceOnly=mergeSubmission(before,{files:[],narration:[{id:'intro',text:'A revised explanation.'}]});
  assert.deepEqual(voiceOnly.files,before.files);assert.equal(voiceOnly.narration[0].text,'A revised explanation.');
  assert.throws(()=>mergeSubmission(before,{files:[{path:'src/Main.tsx',content:null}]}));
  assert.throws(()=>mergeSubmission(null,{...first(),narration:[{id:'x',text:'One'},{id:'x',text:'Two'}]}));
});
test('review sampling respects measured speech and composition bounds',()=>{
  const media={fps:30,durationInFrames:300,cues:{a:{start:2,end:5,speechEnd:4.8}}};
  assert.deepEqual(cueFrames(media,[{cue:'a',at:.5}]),[105]);
});
test('speech reuse is tied to exact text and voice identity',()=>{
  assert.equal(speechKey('Hello','voice-v1'),speechKey('Hello','voice-v1'));
  assert.notEqual(speechKey('Hello','voice-v1'),speechKey('Hello','voice-v2'));
  assert.notEqual(speechKey('Hello','voice-v1'),speechKey('Hello!','voice-v1'));
});
test('the model budget prevents a hidden fourth request',()=>{
  const budget=new ModelBudget(3);assert.equal(budget.claim(),1);assert.equal(budget.claim(),2);assert.equal(budget.claim(),3);
  assert.throws(()=>budget.claim(),/budget exhausted/);assert.equal(budget.calls,3);
});
