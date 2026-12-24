import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {produceAnimation} from '../browser/pipeline.mjs';

test('working controls and slow playback do not fail a short motion sample',{skip:!process.env.CHROME_PATH},async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'lh-slow-playback-'));
  try{
    const output=await produceAnimation({title:'Slow playback check',html:'<!doctype html><html><head></head><body><output id="value">0</output><button id="step">Step</button><script>let value=0;function advance(){document.getElementById("value").textContent=String(++value)}document.getElementById("step").onclick=advance;setInterval(advance,60000)</script></body></html>',probe:'(()=>{document.getElementById("step").click();return document.getElementById("value").textContent==="1"})()'},{directory});
    assert.equal(output.result.tested,true);
    assert.ok(output.report.views.every(view=>view.interaction&&!view.visualChangeObserved));
  }finally{await fs.rm(directory,{recursive:true,force:true})}
});
