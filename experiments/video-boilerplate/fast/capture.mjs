import fs from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import {ensureBrowser} from '@remotion/renderer';
import {cueFrames} from './contract.mjs';
import {run} from './media.mjs';

export async function captureReview({url,directory,media,inspect,sampleFps=10}){
  await fs.mkdir(directory,{recursive:true});
  const executablePath=process.env.CHROME_PATH??(await ensureBrowser()).path;
  const browser=await puppeteer.launch({executablePath,headless:true,args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const images=[],motionImages=[],motions=[],motionWindows=[],errors=[];
  try{
    const page=await browser.newPage();page.on('pageerror',error=>errors.push(error.message));
    await page.setViewport({width:1920,height:1080,deviceScaleFactor:.5});
    const source=new URL(url);source.searchParams.set('capture','1');source.searchParams.set('preview','1');
    await page.goto(source.href,{waitUntil:'networkidle0',timeout:60000});
    await page.waitForFunction(()=>window.__fastSeek,{timeout:30000});
    await page.evaluate(()=>document.fonts.ready);
    const screenshot=async(frame,file)=>{
      const actual=await page.evaluate(frame=>window.__fastSeek(frame),frame);
      if(actual!==frame)throw new Error('Frame seek did not settle.');
      await page.screenshot({path:file,type:'jpeg',quality:90,captureBeyondViewport:false});
      if(errors.length)throw new Error(errors.join('\n'));
    };
    for(const frame of cueFrames(media,inspect)){
      const file=path.join(directory,`frame-${frame}.jpg`);await screenshot(frame,file);images.push({frame,seconds:frame/media.fps,path:file});
    }
    const boundaries=Object.values(media.cues).slice(1).map(c=>c.start);
    const centers=boundaries.length?[...new Set([.15,.5,.85].map(f=>boundaries[Math.round((boundaries.length-1)*f)]))]:[media.duration/2];
    for(const [i,center] of centers.entries()){
      const first=Math.max(0,Math.min(media.durationInFrames-36,Math.round(center*media.fps)-12)),last=Math.min(media.durationInFrames-1,first+35);
      const frames=path.join(directory,'window-'+i);await fs.rm(frames,{recursive:true,force:true});await fs.mkdir(frames,{recursive:true});
      for(let n=0;n<Math.ceil((last-first+1)*sampleFps/media.fps);n++)await screenshot(Math.min(last,first+Math.round(n*media.fps/sampleFps)),path.join(frames,`${String(n).padStart(3,'0')}.jpg`));
      const file=path.join(directory,`motion-${i}.mp4`);
      await run('ffmpeg',['-v','error','-y','-framerate',String(sampleFps),'-i',path.join(frames,'%03d.jpg'),'-c:v','libx264','-pix_fmt','yuv420p',file]);
      for(const offset of [0,.4,.8]){
        const sample=path.join(directory,`motion-${i}-${offset}.jpg`);
        await run('ffmpeg',['-v','error','-y','-ss',String(offset),'-i',file,'-frames:v','1',sample]);
        motionImages.push({seconds:first/media.fps+offset,path:sample});
      }
      motions.push(file);motionWindows.push([first/media.fps,(last+1)/media.fps]);
    }
    return {images,motionImages,motions,motionWindows,renderer:'persistent-player',sampleFps,errors};
  }finally{await browser.close()}
}
