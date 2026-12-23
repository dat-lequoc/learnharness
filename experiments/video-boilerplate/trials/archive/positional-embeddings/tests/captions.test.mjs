import test from 'node:test';
import assert from 'node:assert/strict';
import {formatCaptions,timestamp} from '../scripts/caption-format.mjs';
import {numbers} from '../scripts/project.mjs';

test('caption timestamps retain millisecond precision across minute boundaries',()=>{
  assert.equal(timestamp(59.9996),'00:01:00.000');
  assert.equal(timestamp(3661.125,','),'01:01:01,125');
});
test('caption conversion preserves multiline multilingual text and format syntax',()=>{
  const cues=[{start:.25,end:2.5,text:'Hello <world>\nXin chào'}];
  assert.equal(formatCaptions(cues,'vtt'),'WEBVTT\n\n1\n00:00:00.250 --> 00:00:02.500\nHello &lt;world&gt;\nXin chào\n');
  assert.match(formatCaptions(cues,'srt'),/00:00:00,250 --> 00:00:02,500/);
});
test('invalid media ranges and zero-length caption cues are rejected',()=>{
  assert.throws(()=>formatCaptions([{start:2,end:2,text:'bad'}],'vtt'));
  assert.throws(()=>formatCaptions([{start:0,end:Infinity,text:'bad'}],'srt'));
  assert.throws(()=>numbers('0,,2','frames',{integer:true}));
  assert.throws(()=>numbers('-1','frames',{integer:true}));
  assert.throws(()=>numbers('1.5','frames',{integer:true}));
  assert.deepEqual(numbers('0, 0.25, 2','times'),[0,.25,2]);
});
