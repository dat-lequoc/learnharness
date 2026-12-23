import {Script} from 'node:vm';
import {parseHTML} from 'linkedom';

/** Syntax validation only; execution happens in an isolated browser, never in Node. */
export function compileDocument(input){
  if(typeof input.title!=='string'||!input.title.trim()||input.title.length>180)throw new Error('Provide a short title.');
  if(typeof input.html!=='string'||Buffer.byteLength(input.html)>512*1024||!/<html[\s>]/i.test(input.html)||!/<head[\s>]/i.test(input.html))throw new Error('Provide a complete self-contained HTML document, at most 512 KiB.');
  if(typeof input.probe!=='string'||!input.probe.trim()||input.probe.length>12000)throw new Error('Provide a JavaScript interaction check returning true.');
  const {document}=parseHTML(input.html);let scripts=0;
  for(const script of document.querySelectorAll('script')){
    if(script.hasAttribute('src'))throw new Error('Bundle scripts inline; external scripts are unavailable in the Android reader.');
    const type=(script.getAttribute('type')??'').trim().toLowerCase();
    if(['application/json','application/ld+json'].includes(type)){JSON.parse(script.textContent);continue}
    if(!['','text/javascript','application/javascript'].includes(type))throw new Error('Use ordinary inline JavaScript; no module imports or TypeScript in the delivered HTML.');
    new Script(script.textContent,{filename:`animation-script-${++scripts}.js`});
  }
  if(!scripts)throw new Error('Supply executable animation code.');
  new Script(input.probe,{filename:'animation-probe.js'});
  // Android delivers this in an opaque-origin frame. Keep it independent of
  // localhost, remote CDNs and native bridges on every client.
  const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  const html=input.html.replace(/<head([^>]*)>/i,`<head$1><meta http-equiv="Content-Security-Policy" content="${policy}">`);
  return {title:input.title.trim(),html,probe:input.probe,scripts,bytes:Buffer.byteLength(html)};
}
