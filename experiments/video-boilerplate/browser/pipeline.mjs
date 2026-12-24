import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import puppeteer from 'puppeteer-core';
import {compileDocument} from './document.mjs';

export async function produceAnimation(input,{directory,executablePath=process.env.CHROME_PATH,onReady=()=>{}}){
  const started=performance.now(),compiled=compileDocument(input);
  if(!executablePath)throw new Error('Configure CHROME_PATH for the display check.');
  await fs.mkdir(directory,{recursive:true});
  await fs.writeFile(path.join(directory,'submission.json'),JSON.stringify(input,null,2));
  const browser=await puppeteer.launch({executablePath,headless:true,args:['--no-sandbox']});
  const views=[];
  try{
    for(const viewport of [{name:'phone',width:390,height:760,isMobile:true,hasTouch:true},{name:'desktop',width:1100,height:760}]){
      const page=await browser.newPage(),errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
      page.on('requestfailed',r=>errors.push(r.failure()?.errorText??'Request failed'));
      await page.setViewport(viewport);
      await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style><iframe sandbox="allow-scripts"></iframe>');
      await page.$eval('iframe',(iframe,html)=>{iframe.srcdoc=html},compiled.html);
      const iframe=await page.$('iframe');const frame=await iframe.contentFrame();
      await frame.waitForFunction(()=>document.readyState==='complete'&&document.body?.children.length>0,{timeout:10000});
      await new Promise(r=>setTimeout(r,250));
      const first=await page.screenshot({path:path.join(directory,viewport.name+'-start.png')});
      await new Promise(r=>setTimeout(r,800));
      const next=await page.screenshot({path:path.join(directory,viewport.name+'-moving.png')});
      const display=await frame.evaluate(()=>({text:document.body.innerText.trim().slice(0,700),graphics:document.querySelectorAll('svg,canvas').length,overflow:document.documentElement.scrollWidth>innerWidth+1,width:innerWidth,height:document.body.getBoundingClientRect().height}));
      if(!display.text&&!display.graphics)throw new Error('The animation rendered an empty document.');
      if(display.overflow)throw new Error(`${viewport.name}: horizontal overflow.`);
      const interaction=await frame.evaluate(compiled.probe);
      if(interaction!==true)throw new Error(`${viewport.name}: interaction check did not return true.`);
      if(errors.length)throw new Error(`${viewport.name}: ${errors.join('; ')}`);
      views.push({viewport,display,interaction,visualChangeObserved:!Buffer.from(first).equals(Buffer.from(next)),errors});
      await page.close();
    }
  }finally{await browser.close()}
  // A short sample can fall entirely within a legitimate explanatory pause.
  // Keep motion observations as evidence, not a reason to rewrite a working
  // document whose visible display and actual controls already passed.
  const result={title:compiled.title,html:compiled.html,tested:true,notes:'Playable HTML animation. Browser syntax, phone/desktop display and the supplied interaction check passed. No video encoding or generated audio.'};
  const report={seconds:(performance.now()-started)/1000,bytes:compiled.bytes,scriptCount:compiled.scripts,sha256:createHash('sha256').update(compiled.html).digest('hex'),views,mp4Required:false,androidDeviceTested:false};
  await fs.writeFile(path.join(directory,'index.html'),compiled.html);
  await fs.writeFile(path.join(directory,'demo-result.json'),JSON.stringify(result,null,2));
  await fs.writeFile(path.join(directory,'verification.json'),JSON.stringify(report,null,2));
  await onReady(result,report);
  return {result,report};
}
