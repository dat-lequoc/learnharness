import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const [url,destination]=process.argv.slice(2);
if(!url||!destination||!process.env.CHROME_PATH)throw new Error('Supply URL, output directory and CHROME_PATH.');
await fs.mkdir(destination,{recursive:true});
const metadata=await (await fetch(new URL('metadata.json',url))).json();
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,headless:true,protocolTimeout:180000,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required','--enable-unsafe-swiftshader']});
const results=[];
try {
  for(const viewport of [{name:'desktop',width:1440,height:1000},{name:'mobile',width:390,height:844}]){
    const page=await browser.newPage(),errors=[],failedRequests=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('requestfailed',request=>failedRequests.push({url:request.url(),error:request.failure()?.errorText}));
    await page.setViewport(viewport);
    const previewUrl=new URL(url);previewUrl.searchParams.set('preview','1');
    await page.goto(previewUrl.href,{waitUntil:'networkidle0',timeout:60000});
    await page.waitForFunction(()=>window.__fastPlayer,{timeout:30000});
    const initial=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth+1,audio:[...document.querySelectorAll('audio')].map(a=>({source:a.currentSrc,error:a.error?.message??null,readyState:a.readyState})),webglCanvases:document.querySelectorAll('canvas').length}));
    assert.equal(initial.overflow,false);assert.ok(initial.audio.some(a=>a.source.endsWith('narration.wav')&&a.readyState>=2));assert.ok(initial.audio.every(a=>!a.error));
    const seeks=[];
    for(const fraction of [.1,.45,.8]){
      const frame=Math.floor(metadata.durationInFrames*fraction);
      await page.evaluate(frame=>{window.__fastPlayer.pause();window.__fastPlayer.seekTo(frame)},frame);
      await page.waitForFunction(frame=>window.__fastPlayer.getCurrentFrame()===frame,{},frame);
      const check=await page.evaluate(()=>({frame:window.__fastPlayer.getCurrentFrame(),caption:document.getElementById('caption').textContent}));
      seeks.push(check);
      await page.screenshot({path:path.join(destination,`${viewport.name}-${fraction}.png`),fullPage:true});
    }
    assert.ok(seeks.some(s=>s.caption.length));
    const canvasState=()=>{
      const source=document.querySelector('canvas');if(!source)return null;
      const sample=document.createElement('canvas');sample.width=32;sample.height=18;
      const context=sample.getContext('2d');context.drawImage(source,0,0,32,18);
      const pixels=context.getImageData(0,0,32,18).data;let alpha=0;
      for(let i=3;i<pixels.length;i+=4)alpha+=pixels[i];
      return {width:source.width,height:source.height,displayWidth:source.getBoundingClientRect().width,alpha};
    };
    await page.evaluate(frame=>window.__fastPlayer.seekTo(frame),Math.floor(metadata.fps*2));
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const beforeResize=await page.evaluate(canvasState);
    await page.setViewport({width:viewport.name==='desktop'?390:1440,height:844});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    if(beforeResize)await page.waitForFunction(()=>{const canvas=document.querySelector('canvas');return Math.abs(canvas.width-Math.floor(Math.min(1152,Math.max(288,canvas.getBoundingClientRect().width*devicePixelRatio))))<2},{timeout:5000});
    const afterResize=await page.evaluate(canvasState);
    if(beforeResize?.alpha>0)assert.ok(afterResize?.alpha>0,'Resizing a paused preview must preserve its 3D scene');
    await page.setViewport(viewport);
    const playback=await page.evaluate(async({total,fps,full})=>{
      const p=window.__fastPlayer;p.mute();p.seekTo(full?0:Math.max(0,total-90));window.__fastFrames=[];
      const start=performance.now();
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('Playback timeout')),(full?total/fps+40:45)*1000);
        p.addEventListener('ended',()=>{clearTimeout(timer);resolve()},{once:true});p.play();
      });
      const samples=window.__fastFrames;
      const gaps=samples.slice(1).map((s,i)=>s.at-samples[i].at).sort((a,b)=>a-b);
      return {ended:true,elapsedSeconds:(performance.now()-start)/1000,frame:p.getCurrentFrame(),lastPlayedFrame:Math.max(...samples.map(s=>s.frame)),samples:samples.length,p95FrameGapMs:gaps[Math.floor(gaps.length*.95)]??null,maxFrameGapMs:gaps.at(-1)??null};
    },{total:metadata.durationInFrames,fps:metadata.fps,full:viewport.name==='desktop'});
    assert.ok(playback.samples>10);assert.ok(playback.lastPlayedFrame>=metadata.durationInFrames-3);assert.deepEqual(errors,[]);
    const status=await page.evaluate(()=>({text:document.getElementById('status').textContent,downloadVisible:!document.getElementById('download').hidden,download:document.getElementById('download').getAttribute('href')}));
    results.push({viewport,initial,seeks,resize:{before:beforeResize,after:afterResize},playback,status,errors,failedRequests});
    console.log(viewport.name,JSON.stringify(playback));await page.close();
  }
}finally{await browser.close()}
await fs.writeFile(path.join(destination,'report.json'),JSON.stringify({url,metadata,results,listeningReview:false},null,2));
