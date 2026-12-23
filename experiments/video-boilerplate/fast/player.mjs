import fs from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';

const escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export async function player(workspace,destination,{title,media,captions,revision}){
  await fs.mkdir(destination,{recursive:true});
  await fs.cp(path.join(workspace,'public'),path.join(destination,'assets'),{recursive:true});
  const source=`import React,{useEffect,useRef} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {Player,type PlayerRef} from '@remotion/player';
import {Film} from './Root';
import data from './media.json';
const cues=${JSON.stringify(captions)};
const capture=new URL(location.href).searchParams.has('capture');
if(capture){const style=document.createElement('style');style.textContent='body{overflow:hidden}#video-shell{max-width:none!important;width:1920px!important;margin:0!important;padding:0!important}#video-shell>h1,#video-shell>#caption,#video-shell>footer{display:none!important}';document.head.append(style)}
function App(){const ref=useRef<PlayerRef>(null);
 useEffect(()=>{const p=ref.current!;(window as any).__fastPlayer=p;(window as any).__fastFrames=[];
 (window as any).__fastSeek=(frame:number)=>{flushSync(()=>p.seekTo(frame));return p.getCurrentFrame()};
 const update=(event:any)=>{const frame=event.detail.frame;const t=frame/data.media.fps;document.getElementById('caption')!.textContent=cues.find(c=>t>=c.start&&t<c.end)?.text??'';(window as any).__fastFrames.push({frame,at:performance.now()})};
 p.addEventListener('frameupdate',update);return()=>p.removeEventListener('frameupdate',update)},[]);
 return <Player ref={ref} component={Film} inputProps={{...data,preview:true}} durationInFrames={data.media.durationInFrames} fps={data.media.fps} compositionWidth={1920} compositionHeight={1080} controls={!capture} style={{width:'100%'}}/>;
}
createRoot(document.getElementById('player')!).render(<App/>);
const revision=${revision};
setInterval(async()=>{try{const response=await fetch('./status.json',{cache:'no-store'});const status=await response.json();document.getElementById('status')!.textContent=status.message;if(status.revision&&status.revision!==revision)location.reload();if(status.video){const a=document.getElementById('download') as HTMLAnchorElement;a.hidden=false;a.href=status.video;document.getElementById('finished')!.hidden=false}}catch{}},2000);`;
  const entry=path.join(workspace,'src/player.tsx');await fs.writeFile(entry,source);
  await build({entryPoints:[entry],outfile:path.join(destination,'bundle.js'),bundle:true,platform:'browser',format:'iife',target:'es2022',minify:true,define:{'process.env.NODE_ENV':'"production"'},logLevel:'silent'});
  const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{margin:0;font:16px system-ui,sans-serif}#video-shell{max-width:1280px;margin:24px auto;padding:0 12px}#video-shell>h1{font-size:20px;margin:0 0 12px}#player{width:100%}#caption{min-height:2.5em;text-align:center;margin:8px 0;font-size:clamp(15px,2.5vw,20px)}#video-shell>footer{display:flex;gap:18px;align-items:center;flex-wrap:wrap}#status{color:#555}#video-shell>footer a{color:#154aa0}</style><main id="video-shell"><h1>${escape(title)}</h1><div id="player"></div><p id="caption" aria-live="off"></p><footer><span id="status">Preview · checking visuals</span><a id="finished" hidden href="./">Play finished video</a><a id="download" hidden download>Download MP4</a><a href="assets/captions.vtt" download>Captions</a></footer></main><script>window.remotion_staticBase=new URL('./assets',location.href).pathname;</script><script src="playback.js"></script></html>`;
  await fs.copyFile(path.join(import.meta.dirname,'playback.js'),path.join(destination,'playback.js'));
  await fs.writeFile(path.join(destination,'index.html'),html);
  await fs.writeFile(path.join(destination,'metadata.json'),JSON.stringify({title,revision,durationSeconds:media.duration,durationInFrames:media.durationInFrames,fps:media.fps},null,2));
}
