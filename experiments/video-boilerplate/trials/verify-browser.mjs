import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {execFileSync} from 'node:child_process';
import puppeteer from 'puppeteer-core';

const {values}=parseArgs({options:{project:{type:'string'},url:{type:'string'},out:{type:'string'},width:{type:'string'},height:{type:'string'}}});
if(!values.project||!values.url||!process.env.CHROME_PATH)throw new Error('Supply --project, --url and CHROME_PATH.');
const project=path.resolve(values.project),output=path.resolve(values.out??path.join(project,'out/browser-check'));
await fs.mkdir(output,{recursive:true});
const mp4=path.join(project,'out/video.mp4');
const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_format','-show_streams','-of','json',mp4],{encoding:'utf8'}));
const videoStream=probe.streams.find(s=>s.codec_type==='video'),audioStream=probe.streams.find(s=>s.codec_type==='audio');
assert.ok(videoStream&&audioStream,'A narrated export needs video and audio');
assert.equal(videoStream.width,Number(values.width??1920));assert.equal(videoStream.height,Number(values.height??1080));
const duration=Number(probe.format.duration);assert.ok(duration>5);
execFileSync('ffmpeg',['-v','error','-i',mp4,'-f','null','-'],{timeout:120000,maxBuffer:1024*1024});
// FFmpeg's measurement report is on stderr.
const {spawnSync}=await import('node:child_process');
const levels=spawnSync('ffmpeg',['-hide_banner','-i',mp4,'-af','loudnorm=I=-18:TP=-3:LRA=7:print_format=json','-f','null','-'],{encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
assert.equal(levels.status,0);const levelMatch=levels.stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
const measuredLoudness=levelMatch?JSON.parse(levelMatch[0]):null;
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH,headless:true,protocolTimeout:(duration+60)*1000,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
const reports=[];
try {
  for(const viewport of [{name:'desktop',width:1440,height:1000},{name:'mobile',width:390,height:844}]) {
    const page=await browser.newPage();const pageErrors=[],networkErrors=[];
    page.on('pageerror',error=>pageErrors.push(error.message));
    page.on('requestfailed',request=>networkErrors.push({url:request.url(),error:request.failure()?.errorText}));
    await page.setViewport({width:viewport.width,height:viewport.height});
    await page.goto(values.url,{waitUntil:'networkidle0',timeout:60000});
    await page.waitForSelector('video');
    await page.waitForFunction(()=>{const video=document.querySelector('video');return video?.readyState>=2||!!video?.error},{timeout:60000});
    const initial=await page.evaluate(()=>{
      const video=document.querySelector('video');return {error:video.error?.message??null,width:video.videoWidth,height:video.videoHeight,duration:video.duration,currentSrc:video.currentSrc,overflow:document.documentElement.scrollWidth>innerWidth+1,sources:[...video.querySelectorAll('source')].map(s=>({src:s.src,type:s.type}))};
    });
    assert.equal(initial.error,null);assert.equal(initial.width,videoStream.width);assert.equal(initial.height,videoStream.height);assert.ok(Math.abs(initial.duration-duration)<.25);assert.equal(initial.overflow,false);
    const seekTimes=[duration*.1,duration*.45,duration*.8];
    const seeks=[];
    for(const time of seekTimes) {
      await page.evaluate(async time=>{const v=document.querySelector('video');v.pause();await new Promise((resolve,reject)=>{v.addEventListener('seeked',resolve,{once:true});v.addEventListener('error',()=>reject(new Error('seek error')),{once:true});v.currentTime=time})},time);
      const check=await page.evaluate(()=>({time:document.querySelector('video').currentTime,readyState:document.querySelector('video').readyState}));
      assert.ok(Math.abs(check.time-time)<.15);assert.ok(check.readyState>=2);seeks.push(check);
    }
    const captions=await page.evaluate(async()=>{
      const v=document.querySelector('video');const track=v.querySelector('track[kind="captions"],track[kind="subtitles"]');
      if(!track)return null;
      track.track.mode='showing';
      if(track.readyState!==2)await new Promise((resolve,reject)=>{track.addEventListener('load',resolve,{once:true});track.addEventListener('error',()=>reject(new Error('captions failed')),{once:true});setTimeout(()=>reject(new Error('caption timeout')),15000)});
      return {readyState:track.readyState,cues:[...track.track.cues].map(cue=>({start:cue.startTime,end:cue.endTime,text:cue.text}))};
    });
    assert.ok(captions?.cues.length,'External captions must load');assert.ok(captions.cues.every(cue=>cue.start>=0&&cue.end>cue.start&&cue.end<=duration+.25));
    const controls={};
    const chapter=await page.evaluate(()=>{
      const v=document.querySelector('video');v.muted=true;
      const buttons=[...document.querySelectorAll('button[data-time]')],button=buttons.at(-1);
      if(!button)return null;
      const target=Number(button.dataset.time);button.click();return {target,label:button.textContent};
    });
    if(chapter){
      await page.waitForFunction(target=>{const v=document.querySelector('video');return !v.paused&&v.readyState>=2&&Math.abs(v.currentTime-target)<2},{timeout:15000},chapter.target);
      controls.chapter={...chapter,passed:true};
    }
    if(await page.$('#slow')){
      await page.evaluate(()=>document.querySelector('#slow').click());
      await page.waitForFunction(()=>{const v=document.querySelector('video');return !v.paused&&v.readyState>=2&&v.playbackRate===.65&&v.currentTime>=48.45&&v.currentTime<51},{timeout:15000});
      controls.slowReplay=await page.evaluate(()=>({rate:document.querySelector('video').playbackRate,time:document.querySelector('video').currentTime}));
      await page.evaluate(()=>{document.querySelector('video').currentTime=56.6});
      await page.waitForFunction(()=>document.querySelector('video').playbackRate===1,{timeout:15000});
      controls.automaticNormalSpeedRestored=true;
    }
    await page.evaluate(()=>document.querySelector('video').pause());
    await page.screenshot({path:path.join(output,viewport.name+'.png'),fullPage:true});
    const playback=await page.evaluate(async({duration,full})=>{
      const v=document.querySelector('video');v.muted=true;v.currentTime=full?0:Math.max(0,duration-3);v.playbackRate=1;
      const start=performance.now();let stalls=0;v.addEventListener('waiting',()=>stalls++);
      await v.play();await new Promise((resolve,reject)=>{v.addEventListener('ended',resolve,{once:true});v.addEventListener('error',()=>reject(new Error(v.error?.message)),{once:true});setTimeout(()=>reject(new Error('Playback timeout')),(full?duration+30:35)*1000)});
      const quality=v.getVideoPlaybackQuality();
      return {ended:v.ended,currentTime:v.currentTime,elapsedSeconds:(performance.now()-start)/1000,stalls,error:v.error?.message??null,decodedFrames:quality.totalVideoFrames,droppedFrames:quality.droppedVideoFrames};
    },{duration,full:viewport.name==='desktop'});
    assert.equal(playback.ended,true);assert.equal(playback.error,null);assert.deepEqual(pageErrors,[]);
    const head=await fetch(initial.currentSrc,{method:'HEAD'});assert.equal(head.status,200);
    const range=await fetch(initial.currentSrc,{headers:{Range:'bytes=0-63'}});assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,64);
    reports.push({viewport,initial,seeks,captions,controls,playback,pageErrors,networkErrors,byteRanges:true});
    console.log(viewport.name,'PASS',JSON.stringify({duration,elapsed:playback.elapsedSeconds,cues:captions.cues.length}));
    await page.close();
  }
} finally {await browser.close()}
const report={actualMP4FullyDecoded:true,duration,width:videoStream.width,height:videoStream.height,frameRate:videoStream.r_frame_rate,videoCodec:videoStream.codec_name,audioCodec:audioStream.codec_name,measuredLoudness,browser:reports,listeningReview:false};
await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
console.log('Browser and media verification PASS');
