import test from 'node:test';
import assert from 'node:assert/strict';
import {compileDocument} from '../browser/document.mjs';
const input={title:'An idea',html:'<!doctype html><html><head></head><body><svg></svg><script>const text="hello";</script></body></html>',probe:'document.querySelector("svg") !== null'};
test('browser artifact compiles inline source without executing it on the server',()=>{
  const out=compileDocument({...input,html:input.html.replace('const text="hello";','throw new Error("must not execute in Node");')});
  assert.equal(out.scripts,1);assert.match(out.html,/Content-Security-Policy/);assert.match(out.html,/connect-src 'none'/);
});
test('invalid JavaScript and broken probes cannot be delivered',()=>{
  assert.throws(()=>compileDocument({...input,html:input.html.replace('const text="hello";','const = ;')}),SyntaxError);
  assert.throws(()=>compileDocument({...input,probe:'(()=>{' }),SyntaxError);
});
test('Android artifacts reject remote and module scripts',()=>{
  assert.throws(()=>compileDocument({...input,html:input.html.replace('<script>','<script src="https://example.com/library.js">')}),/external scripts/);
  assert.throws(()=>compileDocument({...input,html:input.html.replace('<script>','<script type="module">')}),/no module imports/);
});
