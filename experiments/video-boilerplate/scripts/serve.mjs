import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {args,resolveFile} from './project.mjs';
const {values}=args({dir:{type:'string'},port:{type:'string'}});
const directory=resolveFile(values.dir??'out');fs.mkdirSync(directory,{recursive:true});
const root=fs.realpathSync(directory),port=Number(values.port??44762);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid port.');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg','.vtt':'text/vtt; charset=utf-8','.srt':'text/plain; charset=utf-8','.txt':'text/plain; charset=utf-8','.woff2':'font/woff2'};
const escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const within=file=>file===root||file.startsWith(root+path.sep);
const server=http.createServer((req,res)=>{
  try {
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end();return}
    const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    let file=path.resolve(root,'.'+pathname);
    if(!within(file)){res.writeHead(403);res.end();return}
    file=fs.realpathSync(file);
    if(!within(file)){res.writeHead(403);res.end();return}
    let stat=fs.statSync(file);
    if(stat.isDirectory()) {
      const index=path.join(file,'index.html');
      if(fs.existsSync(index)){file=fs.realpathSync(index);if(!within(file)){res.writeHead(403);res.end();return}stat=fs.statSync(file)}
      else {
        const base=pathname.endsWith('/')?pathname:pathname+'/';
        const html='<!doctype html><meta charset="utf-8"><title>Output files</title><h1>Output files</h1><ul>'+fs.readdirSync(file,{withFileTypes:true}).map(item=>'<li><a href="'+escape(base+encodeURIComponent(item.name)+(item.isDirectory()?'/':''))+'">'+escape(item.name)+(item.isDirectory()?'/':'')+'</a></li>').join('')+'</ul>';
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':Buffer.byteLength(html)});res.end(req.method==='HEAD'?undefined:html);return;
      }
    }
    if(!stat.isFile())throw new Error('Not a file');
    let start=0,end=stat.size-1,status=200;
    const headers={'Content-Type':types[path.extname(file)]??'application/octet-stream','Accept-Ranges':'bytes','Cache-Control':'no-cache'};
    if(req.headers.range) {
      const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if(!match||(!match[1]&&!match[2])){res.writeHead(416,{'Content-Range':'bytes */'+stat.size});res.end();return}
      if(!match[1])start=Math.max(0,stat.size-Number(match[2]));
      else {start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]))}
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||start>=stat.size){res.writeHead(416,{'Content-Range':'bytes */'+stat.size});res.end();return}
      headers['Content-Range']=`bytes ${start}-${end}/${stat.size}`;status=206;
    }
    headers['Content-Length']=Math.max(0,end-start+1);res.writeHead(status,headers);
    if(req.method==='HEAD'||stat.size===0){res.end();return}
    const stream=fs.createReadStream(file,{start,end});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
  } catch {if(!res.headersSent)res.writeHead(404);res.end()}
});
server.listen(port,'127.0.0.1',()=>console.log(`Output files: http://localhost:${port}/`));
