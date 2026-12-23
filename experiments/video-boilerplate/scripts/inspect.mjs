import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {args,resolveFile,numbers} from './project.mjs';

const {values}=args({input:{type:'string'},out:{type:'string'},times:{type:'string'},window:{type:'string'},fps:{type:'string'},'expect-audio':{type:'boolean'}});
if(!values.input)throw new Error('Pass --input path/to/video.');
const input=resolveFile(values.input),directory=resolveFile(values.out??'out/inspection');
await fs.mkdir(directory,{recursive:true});
const media=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',input],{encoding:'utf8'}));
const video=media.streams.find(s=>s.codec_type==='video'),audio=media.streams.find(s=>s.codec_type==='audio');
if(!video)throw new Error('No video stream.');
if(values['expect-audio']&&!audio)throw new Error('Expected an audio stream.');
const duration=Number(media.format.duration);
execFileSync('ffmpeg',['-v','error','-i',input,'-f','null','-'],{maxBuffer:1024*1024});
const samples=[];
if(values.times)for(const time of numbers(values.times,'times')) {
  if(time>=duration)throw new Error('Sample time is outside the video.');
  const file=path.join(directory,'at-'+String(time).replace('.','_')+'.png');
  execFileSync('ffmpeg',['-v','error','-y','-ss',String(time),'-i',input,'-frames:v','1',file]);
  samples.push({seconds:time,file});
}
let motion=null;
if(values.window) {
  const parts=values.window.split(':');
  if(parts.length!==2)throw new Error('Use --window start:end in seconds.');
  const [start,end]=numbers(parts.join(','),'window');
  const fps=Number(values.fps??4);
  if(!(start<end&&end<=duration&&fps>0&&fps<=video.r_frame_rate.split('/').reduce((a,b)=>a/Number(b))&&Number.isFinite(fps)))throw new Error('Invalid motion window or sample FPS.');
  const clip=path.join(directory,'motion.mp4');
  execFileSync('ffmpeg',['-v','error','-y','-ss',String(start),'-i',input,'-t',String(end-start),'-c:v','libx264','-crf','18','-c:a','aac',clip]);
  execFileSync('ffmpeg',['-v','error','-y','-ss',String(start),'-i',input,'-t',String(end-start),'-vf','fps='+fps,path.join(directory,'motion-%04d.png')]);
  motion={start,end,sampleFps:fps,clip};
}
const report={input,decoded:true,durationSeconds:duration,width:video.width,height:video.height,frameRate:video.r_frame_rate,frames:video.nb_frames??null,videoCodec:video.codec_name,audio:audio?{codec:audio.codec_name,sampleRate:audio.sample_rate,channels:audio.channels}:null,bytes:Number(media.format.size),samples,motion,visualReview:'Required separately: inspect these frames and motion clip.',listeningReview:'Not performed by this command.'};
await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
