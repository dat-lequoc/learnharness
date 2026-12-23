import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {args,resolveFile,parentDirectory} from './project.mjs';

const {values,positionals}=args({input:{type:'string'},out:{type:'string'},text:{type:'string'},socket:{type:'string'},lufs:{type:'string'},peak:{type:'string'},codec:{type:'string'}},true);
const command=positionals[0];
if(command==='probe') {
  if(!values.input)throw new Error('Pass --input audio-file.');
  console.log(execFileSync('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,codec_name,sample_rate,channels','-of','json',resolveFile(values.input)],{encoding:'utf8'}));
} else if(command==='tts') {
  if(!values.text||!values.out)throw new Error('Pass --text narration.txt --out public/narration.mp3.');
  const socketPath=values.socket??process.env.KOKORO_SOCKET;
  if(!socketPath)throw new Error('Pass --socket or set KOKORO_SOCKET for an existing compatible TTS service.');
  const narration=await fs.readFile(resolveFile(values.text),'utf8');if(!narration.trim())throw new Error('Narration is empty.');
  const output=resolveFile(values.out);await parentDirectory(output);
  const bytes=await new Promise((resolve,reject)=>{
    const chunks=[],socket=net.createConnection(socketPath);
    socket.setTimeout(120000,()=>socket.destroy(new Error('TTS service timed out')));
    socket.on('connect',()=>socket.end(narration));socket.on('data',c=>chunks.push(c));socket.on('error',reject);
    socket.on('end',()=>{const data=Buffer.concat(chunks);data.length?resolve(data):reject(new Error('TTS returned no audio'))});
  });
  const temporary=output+'.tmp';await fs.writeFile(temporary,bytes);
  try {
    const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',temporary],{encoding:'utf8'}));
    if(!probe.streams.some(s=>s.codec_type==='audio'))throw new Error('The service response is not audio.');
    await fs.rename(temporary,output);console.log(JSON.stringify({output,durationSeconds:Number(probe.format.duration),voice:'Selected by the connected service, not by this boilerplate.'},null,2));
  } finally {await fs.rm(temporary,{force:true})}
} else if(command==='master') {
  if(!values.input||!values.out)throw new Error('Pass --input video --out a-different-output-file.');
  const input=resolveFile(values.input),output=resolveFile(values.out);
  if(input===output)throw new Error('Use a distinct output to retain the original.');
  const lufs=Number(values.lufs??-18),peak=Number(values.peak??-3);
  if(!Number.isFinite(lufs)||lufs< -70||lufs> -5||!Number.isFinite(peak)||peak< -9||peak>0)throw new Error('Loudness targets exceed FFmpeg loudnorm limits.');
  await parentDirectory(output);
  execFileSync('ffmpeg',['-v','error','-y','-i',input,'-map','0:v:0','-map','0:a:0','-c:v','copy','-af',`loudnorm=I=${lufs}:TP=${peak}:LRA=7`,'-c:a',values.codec??(path.extname(output)==='.webm'?'libopus':'aac'),output],{maxBuffer:1024*1024});
  const hash=file=>execFileSync('ffmpeg',['-v','error','-i',file,'-map','0:v:0','-c:v','copy','-f','hash','-hash','sha256','-'],{encoding:'utf8'}).trim();
  if(hash(input)!==hash(output))throw new Error('The video stream changed during audio mastering.');
  console.log(JSON.stringify({output,targetLufs:lufs,targetTruePeakDb:peak,pictureUnchanged:true},null,2));
} else throw new Error('Choose audio probe, tts, or master.');
