import fs from 'node:fs/promises';
import path from 'node:path';
import {bundle} from '@remotion/bundler';
import {openBrowser,selectComposition,renderStill,renderMedia} from '@remotion/renderer';
import {mergeSubmission,cueFrames} from './contract.mjs';
import {makeMedia,run,probe,hash} from './media.mjs';
import {player} from './player.mjs';
import {captureReview} from './capture.mjs';

const root=path.resolve(import.meta.dirname,'..');
export class FastProduction {
  constructor({directory,publicDirectory,url,socketPath,voiceKey,reviewMode='renderer',renderScale=1,onProgress=()=>{}}){
    Object.assign(this,{directory,publicDirectory,url,socketPath,voiceKey,reviewMode,renderScale,onProgress});
    if(![1,2/3,.5].includes(renderScale))throw new Error('Supported export scales: 1, 2/3, 1/2.');
    this.revisions=[];this.submission=null;this.started=performance.now();this.current=null;this.phase='created';
  }
  elapsed(){return (performance.now()-this.started)/1000}
  async status(phase,message,extra={}){
    this.phase=phase;await fs.mkdir(this.publicDirectory,{recursive:true});
    await fs.writeFile(path.join(this.publicDirectory,'status.json'),JSON.stringify({phase,message,revision:this.current?.revision??null,...extra}));
    this.onProgress({phase,seconds:this.elapsed(),message,...extra});
  }
  async submit(input){
    const started=performance.now(),revision=this.revisions.length+1;
    const record={revision,startedAtSeconds:this.elapsed(),phases:{},ok:false};this.revisions.push(record);
    let browser;
    try {
      const submission=mergeSubmission(this.submission,input);this.submission=submission;
      const workspace=path.join(this.directory,'revision-'+revision);await fs.mkdir(path.join(workspace,'src'),{recursive:true});
      await fs.symlink(path.join(root,'node_modules'),path.join(workspace,'node_modules'),'dir');
      for(const name of ['package.json','package-lock.json','tsconfig.json'])await fs.copyFile(path.join(root,name),path.join(workspace,name));
      await fs.copyFile(path.join(import.meta.dirname,'runtime.tsx'),path.join(workspace,'src/runtime.tsx'));
      for(const [name,content] of Object.entries(submission.files)){const target=path.join(workspace,name);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,content)}
      const placeholder={media:{fps:30,durationInFrames:30,duration:1,cues:{}},preview:false};
      await fs.writeFile(path.join(workspace,'src/media.json'),JSON.stringify(placeholder));
      await fs.writeFile(path.join(workspace,'src/Root.tsx'),`import {Composition} from 'remotion';\nimport {Main} from './Main';\nimport {Narration,RenderScale,type FilmProps} from './runtime';\nimport data from './media.json';\nexport const Film=(props:FilmProps)=><RenderScale.Provider value={props.renderScale??1}><Main {...props}/><Narration/></RenderScale.Provider>;\nexport const Root=()=> <Composition id="Film" component={Film} width={1920} height={1080} fps={30} durationInFrames={data.media.durationInFrames} defaultProps={data as FilmProps}/>;\n`);
      await fs.writeFile(path.join(workspace,'src/index.ts'),`import {registerRoot} from 'remotion';\nimport {Root} from './Root';\nregisterRoot(Root);\n`);
      await fs.writeFile(path.join(workspace,'submission.json'),JSON.stringify(submission,null,2));
      record.workspace=workspace;record.sourceHash=hash(JSON.stringify(submission.files));
      await this.status('building','Preparing narration and visuals');
      const preflightStarted=performance.now();
      const results=await Promise.allSettled([
        run(process.execPath,[path.join(root,'node_modules/typescript/bin/tsc'),'--noEmit','-p',path.join(workspace,'tsconfig.json')],{cwd:workspace,timeout:60000,maxBuffer:2**20}),
        makeMedia(submission.narration,{publicDir:path.join(workspace,'public'),cacheDir:path.join(root,'.cache/speech'),socketPath:this.socketPath,voiceKey:this.voiceKey,onSpeech:event=>{record.speechRequests=(record.speechRequests??0)+1;this.onProgress({phase:'speech',...event,seconds:this.elapsed()})}})
      ]);
      record.phases.preflightSeconds=(performance.now()-preflightStarted)/1000;
      const failures=results.filter(r=>r.status==='rejected');
      if(results[1].status==='fulfilled'){record.speechRequests=results[1].value.speechRequests;record.speechCacheHits=results[1].value.cacheHits}
      if(failures.length)throw new Error(failures.map(f=>f.reason.stderr||f.reason.stdout||String(f.reason)).join('\n'));
      const {media,captions}=results[1].value;
      const props={media,preview:false,renderScale:this.renderScale};await fs.writeFile(path.join(workspace,'src/media.json'),JSON.stringify(props,null,2));
      record.media=media;record.durationSeconds=media.duration;
      const buildStarted=performance.now();
      await player(workspace,this.publicDirectory,{title:submission.title,media,captions,revision});
      record.previewReadyAtSeconds=this.elapsed();
      this.current={revision,workspace,props,media,captions,submission};
      await this.status('reviewing','Preview · checking visuals',{revision});
      if(this.reviewMode==='player'){
        record.phases.buildSeconds=(performance.now()-buildStarted)/1000;
        const reviewStarted=performance.now();
        const review=await captureReview({url:this.url,directory:path.join(workspace,'review'),media,inspect:submission.inspect});
        record.phases.reviewRenderSeconds=(performance.now()-reviewStarted)/1000;
        this.current={...this.current,...review};
        Object.assign(record,{ok:true,previewUrl:this.url,images:review.images,motionImages:review.motionImages,motionWindows:review.motionWindows,reviewFps:review.sampleFps,reviewRenderer:review.renderer});
        return {ok:true,revision,previewUrl:this.url,durationSeconds:media.duration,technicalChecks:{typecheck:true,overviewFrames:review.images.length,encodedMotionWindows:review.motionWindows,reviewFps:review.sampleFps},media,images:review.images,motionImages:review.motionImages,limitation:'Review proxies are 10 FPS; final video is 30 FPS. No listening review.'};
      }
      const serveUrl=await bundle({entryPoint:path.join(workspace,'src/index.ts'),publicDir:path.join(workspace,'public'),outDir:path.join(workspace,'.bundle')});
      record.phases.buildSeconds=(performance.now()-buildStarted)/1000;
      const chromiumOptions={gl:'swangle'};
      browser=await openBrowser('chrome',{chromiumOptions,logLevel:'error'});
      const composition=await selectComposition({serveUrl,id:'Film',inputProps:props,puppeteerInstance:browser,chromiumOptions});
      const reviewDirectory=path.join(workspace,'review');await fs.mkdir(reviewDirectory,{recursive:true});
      const samplingStarted=performance.now();const frames=cueFrames(media,submission.inspect);
      const images=[];
      for(const frame of frames){
        const output=path.join(reviewDirectory,`frame-${frame}.jpg`);
        await renderStill({serveUrl,composition,inputProps:{...props,preview:true},frame,output,imageFormat:'jpeg',jpegQuality:85,scale:.6,puppeteerInstance:browser,chromiumOptions,logLevel:'error'});
        images.push({frame,seconds:frame/media.fps,path:output});
      }
      // Encoded windows cross measured cue boundaries: endpoint images alone can hide overlap.
      const boundaries=Object.values(media.cues).slice(1).map(c=>c.start);
      const centers=boundaries.length?[...new Set([.15,.5,.85].map(f=>boundaries[Math.round((boundaries.length-1)*f)]))]:[media.duration/2];
      const motionImages=[],motionWindows=[],motions=[];
      for(const [index,center] of centers.entries()){
        const from=Math.max(0,Math.min(media.durationInFrames-36,Math.round(center*media.fps)-12)),to=Math.min(media.durationInFrames-1,from+35);
        const motion=path.join(reviewDirectory,`motion-${index}.mp4`);motions.push(motion);motionWindows.push([from/media.fps,(to+1)/media.fps]);
        await renderMedia({serveUrl,composition,inputProps:{...props,preview:true},outputLocation:motion,frameRange:[from,to],codec:'h264',scale:.5,concurrency:2,puppeteerInstance:browser,chromiumOptions,logLevel:'error',licenseKey:process.env.REMOTION_LICENSE_KEY??'free-license',isProduction:false});
        for(const offset of [0,.4,.8]){
          const file=path.join(reviewDirectory,`motion-${index}-${offset}.jpg`);
          await run('ffmpeg',['-v','error','-y','-ss',String(offset),'-i',motion,'-frames:v','1',file]);
          motionImages.push({seconds:from/media.fps+offset,path:file});
        }
      }
      record.phases.reviewRenderSeconds=(performance.now()-samplingStarted)/1000;
      this.current={...this.current,serveUrl,composition,chromiumOptions,images,motionImages,motions};
      record.ok=true;record.previewUrl=this.url;record.images=images;record.motionImages=motionImages;record.motionWindows=motionWindows;
      return {ok:true,revision,previewUrl:this.url,durationSeconds:media.duration,technicalChecks:{typecheck:true,overviewFrames:images.length,encodedMotionWindows:motionWindows},media,images,motionImages,limitation:'Preview and sampled encoded motion; no listening review. Full export starts after approval.'};
    } catch(error){
      record.error=String(error);await this.status('needs-repair','This draft needs a correction');
      return {ok:false,revision,error:record.error.slice(0,12000),instruction:'Repair the source in one submit_video call. Unchanged narration and files are retained.'};
    } finally {
      if(browser)await browser.close({silent:true});
      record.seconds=(performance.now()-started)/1000;
      await fs.mkdir(this.directory,{recursive:true});await fs.writeFile(path.join(this.directory,'production.json'),JSON.stringify(this.revisions,null,2));
    }
  }
  async export(){
    if(!this.current||!this.revisions.at(-1)?.ok)throw new Error('No technically valid revision to export.');
    const started=performance.now();
    const {workspace,props}=this.current;
    const chromiumOptions=this.current.chromiumOptions??{gl:'swangle'};
    const serveUrl=this.current.serveUrl??await bundle({entryPoint:path.join(workspace,'src/index.ts'),publicDir:path.join(workspace,'public'),outDir:path.join(workspace,'.bundle')});
    const composition=this.current.composition??await selectComposition({serveUrl,id:'Film',inputProps:props,chromiumOptions});
    await this.status('exporting','Ready to watch · preparing MP4 download');
    const output=path.join(workspace,'video.mp4');let last=-1;
    await renderMedia({serveUrl,composition,inputProps:props,outputLocation:output,codec:'h264',scale:this.renderScale,concurrency:3,chromiumOptions,logLevel:'error',licenseKey:process.env.REMOTION_LICENSE_KEY??'free-license',isProduction:false,onProgress:({progress})=>{const step=Math.floor(progress*10);if(step!==last){last=step;this.onProgress({phase:'export-progress',progress:step/10,seconds:this.elapsed()})}}});
    await run('ffmpeg',['-v','error','-i',output,'-f','null','-'],{timeout:120000,maxBuffer:2**20});
    const metadata=await probe(output);
    if(!metadata.streams.some(s=>s.codec_type==='audio'))throw new Error('Export has no narration track.');
    await fs.copyFile(output,path.join(this.publicDirectory,'video.mp4'));
    const report={seconds:(performance.now()-started)/1000,readyAtSeconds:this.elapsed(),durationSeconds:Number(metadata.format.duration),bytes:(await fs.stat(output)).size,decoded:true,audio:true,width:metadata.streams.find(s=>s.codec_type==='video').width,height:metadata.streams.find(s=>s.codec_type==='video').height,renderScale:this.renderScale,sourceHash:this.revisions.at(-1).sourceHash};
    await fs.writeFile(path.join(this.directory,'export.json'),JSON.stringify(report,null,2));
    await this.status('ready',`Ready · ${report.height}p`,{video:'video.mp4',height:report.height});return report;
  }
}
