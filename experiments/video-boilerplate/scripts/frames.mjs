import fs from 'node:fs/promises';
import path from 'node:path';
import {renderStill} from '@remotion/renderer';
import {args,renderOptions,compositionFor,resolveFile,numbers} from './project.mjs';

const {values}=args({...renderOptions,frames:{type:'string'},out:{type:'string'}});
const context=await compositionFor(values),duration=context.composition.durationInFrames;
const frames=values.frames?numbers(values.frames,'frames',{integer:true}):[0,Math.floor((duration-1)/2),duration-1];
if(frames.some(frame=>frame>=duration))throw new Error('A requested frame is outside the composition.');
const directory=resolveFile(values.out??'out/frames');await fs.mkdir(directory,{recursive:true});
const results=[];
for(const frame of [...new Set(frames)]) {
  const output=path.join(directory,String(frame).padStart(6,'0')+'.png');
  await renderStill({...context,frame,output,imageFormat:'png',logLevel:'warn'});
  results.push({frame,timeSeconds:frame/context.composition.fps,path:output});
}
await fs.writeFile(path.join(directory,'frames.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
