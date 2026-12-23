import test from 'node:test';
import assert from 'node:assert/strict';
import {videoMessages} from '../fast/context.mjs';
test('lesson context retains the video request, tool images and subsequent review',()=>{
  const messages=[{role:'user',content:'Old unrelated history'},{role:'assistant',content:[]},{role:'user',content:[{type:'text',text:'Make this video'}]},{role:'assistant',content:[{type:'toolCall',name:'submit_video'}]},{role:'toolResult',content:[{type:'image',data:'image-evidence'}]}];
  const selected=videoMessages(messages,'Make this video');
  assert.equal(selected.length,3);assert.equal(selected[0],messages[2]);assert.equal(selected[2],messages[4]);assert.equal(messages.length,5);
});
test('lesson context fails closed if its request is missing',()=>{
  assert.throws(()=>videoMessages([{role:'user',content:'Different request'}],'Make this video'),/Cannot locate/);
});
test('compacting lesson history preserves SDK system/tool declarations and later updates',()=>{
  const initial={role:'system',content:'Teacher policy',toolsAdded:[{name:'submit_video'}]};
  const update={role:'system',content:'Current constraint',sections:{lesson:'Preserve the exercise'},toolsRemoved:[{name:'old_tool'}]};
  const request={role:'user',content:'Make this video'};
  assert.deepEqual(videoMessages([initial,{role:'user',content:'Old history'},update,request],'Make this video'),[initial,update,request]);
});
