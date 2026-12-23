import fs from 'node:fs/promises';
import {getCompositions,renderMedia} from '@remotion/renderer';
import {args,renderOptions,build,compositionFor,resolveFile,parentDirectory} from './project.mjs';

const {values}=args({...renderOptions,list:{type:'boolean'},out:{type:'string'},codec:{type:'string'},concurrency:{type:'string'},production:{type:'boolean'}});
if(values.list) {
  const compositions=await getCompositions(await build(values));
  console.log(JSON.stringify(compositions.map(({id,width,height,fps,durationInFrames})=>({id,width,height,fps,durationInFrames})),null,2));
} else {
  const started=performance.now();
  const context=await compositionFor(values);
  const output=resolveFile(values.out??'out/video.mp4');await parentDirectory(output);
  const concurrency=values.concurrency===undefined?2:Number(values.concurrency);
  if(!Number.isInteger(concurrency)||concurrency<1)throw new Error('Concurrency must be a positive integer.');
  let last=-1;
  await renderMedia({...context,codec:values.codec??'h264',outputLocation:output,concurrency,
    licenseKey:process.env.REMOTION_LICENSE_KEY??'free-license',isProduction:values.production??false,
    onProgress:({progress})=>{const step=Math.floor(progress*10);if(step!==last){last=step;console.log('Render '+step*10+'%')}}});
  const c=context.composition;
  const report={output,composition:c.id,width:c.width,height:c.height,fps:c.fps,frames:c.durationInFrames,durationSeconds:c.durationInFrames/c.fps,renderWallSeconds:(performance.now()-started)/1000,bytes:(await fs.stat(output)).size};
  await fs.writeFile(output+'.render.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}
