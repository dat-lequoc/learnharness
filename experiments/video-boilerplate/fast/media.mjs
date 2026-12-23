import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {formatCaptions} from '../scripts/caption-format.mjs';
export const run=promisify(execFile);
export const hash=value=>createHash('sha256').update(value).digest('hex');
export const probe=async file=>JSON.parse((await run('ffprobe',['-v','error','-show_streams','-show_format','-of','json',file],{maxBuffer:2**20})).stdout);
export function speechKey(text,voiceKey){return hash(JSON.stringify({text,voiceKey,pcm:'s16le-mono-48000-v1'}))}
async function synthesize(text,socketPath){
  return new Promise((resolve,reject)=>{
    const chunks=[],socket=net.createConnection(socketPath);
    socket.setTimeout(120000,()=>socket.destroy(new Error('Narration service timed out')));
    socket.on('connect',()=>socket.end(text));socket.on('data',chunk=>chunks.push(chunk));socket.on('error',reject);
    socket.on('end',()=>{const bytes=Buffer.concat(chunks);bytes.length?resolve(bytes):reject(new Error('Empty narration response'))});
  });
}
export async function makeMedia(narration,{publicDir,cacheDir,socketPath,voiceKey,fps=30,onSpeech=()=>{}}){
  await Promise.all([fs.mkdir(publicDir,{recursive:true}),fs.mkdir(cacheDir,{recursive:true})]);
  const socket=await fs.stat(socketPath);
  const identity=voiceKey??`${socketPath}:${socket.ino}:${socket.ctimeMs}`;
  const chunks=[];let hits=0,requests=0;
  // This local worker has a single synthesizer; parallel requests do not improve throughput.
  for(const part of narration){
    const key=speechKey(part.text,identity),file=path.join(cacheDir,key+'.wav');
    if(await fs.stat(file).catch(()=>null))hits++;
    else {
      requests++;onSpeech({id:part.id,cached:false});
      const temporary=path.join(cacheDir,key+'.'+randomUUID());
      try {
        await fs.writeFile(temporary,await synthesize(part.text,socketPath));
        if(!(await probe(temporary)).streams.some(s=>s.codec_type==='audio'))throw new Error('Narration response is not audio.');
        await run('ffmpeg',['-v','error','-y','-i',temporary,'-ar','48000','-ac','1','-c:a','pcm_s16le',temporary+'.wav'],{timeout:120000});
        await fs.rename(temporary+'.wav',file);
      } finally {await Promise.all([fs.rm(temporary,{force:true}),fs.rm(temporary+'.wav',{force:true})])}
    }
    const metadata=await probe(file);chunks.push({...part,file,duration:Number(metadata.format.duration)});
  }
  const pieces=[],cues={},captions=[];let at=0;
  for(const [i,part] of chunks.entries()){
    pieces.push(part.file);const start=at,speechEnd=at+part.duration;at=speechEnd;
    const words=part.text.split(/\s+/),count=Math.ceil(words.length/8);
    for(let k=0;k<count;k++){
      const first=k*8,last=Math.min(words.length,first+8);
      captions.push({start:start+part.duration*first/words.length,end:start+part.duration*last/words.length,text:words.slice(first,last).join(' ')});
    }
    if(part.pauseAfter>0){
      const silence=path.join(publicDir,`pause-${i}.wav`);
      await run('ffmpeg',['-v','error','-y','-f','lavfi','-i','anullsrc=r=48000:cl=mono','-t',String(part.pauseAfter),'-c:a','pcm_s16le',silence]);
      pieces.push(silence);at+=part.pauseAfter;
    }
    cues[part.id]={start,speechEnd,end:at,text:part.text};
  }
  const list=path.join(publicDir,'concat.txt');
  await fs.writeFile(list,pieces.map(file=>"file '"+file.replace(/'/g,"'\\''")+"'").join('\n'));
  const output=path.join(publicDir,'narration.wav');
  await run('ffmpeg',['-v','error','-y','-f','concat','-safe','0','-i',list,'-af','loudnorm=I=-18:TP=-3:LRA=7','-ar','48000','-ac','1','-c:a','pcm_s16le',output],{timeout:120000});
  const duration=Number((await probe(output)).format.duration)+1;
  await fs.writeFile(path.join(publicDir,'captions.vtt'),formatCaptions(captions,'vtt'));
  await fs.writeFile(path.join(publicDir,'captions.json'),JSON.stringify(captions));
  await Promise.all([fs.rm(list),...chunks.map((part,i)=>part.pauseAfter>0?fs.rm(path.join(publicDir,`pause-${i}.wav`)):Promise.resolve())]);
  return {media:{fps,duration,durationInFrames:Math.ceil(duration*fps),cues},captions,cacheHits:hits,speechRequests:requests};
}
