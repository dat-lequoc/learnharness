import path from 'node:path';

const protectedFiles=new Set(['src/runtime.tsx','src/Root.tsx','src/index.ts','src/media.json','src/player.tsx']);
export function sourcePath(value) {
  if(typeof value!=='string'||value.includes('\\')||value.includes('\0')||path.posix.normalize(value)!==value||!value.startsWith('src/')||value.split('/').some(p=>!p||p.startsWith('.'))||!/^src\/.+\.(tsx?|jsx?|css|json)$/.test(value)||protectedFiles.has(value))throw new Error('Write authored modules under src/; runtime, Root, index, media and player are managed.');
  return value;
}
export function mergeSubmission(previous,input) {
  if(!input||!Array.isArray(input.files)||(!previous&&!input.files.length))throw new Error('The first submission must include source files.');
  const files={...(previous?.files??{})},seen=new Set();let bytes=0;
  for(const file of input.files){
    const name=sourcePath(file.path);if(seen.has(name))throw new Error('Duplicate source path: '+name);seen.add(name);
    if(file.content===null){delete files[name];continue}
    if(typeof file.content!=='string')throw new Error('Source content must be a string or null.');
    bytes+=Buffer.byteLength(file.content);if(bytes>1024*1024)throw new Error('Source update exceeds 1 MiB.');
    files[name]=file.content;
  }
  if(!files['src/Main.tsx'])throw new Error('Export Main from src/Main.tsx.');
  const title=input.title??previous?.title;
  if(typeof title!=='string'||!title.trim()||title.length>180)throw new Error('Provide a short film title.');
  const narration=input.narration??previous?.narration;
  if(!Array.isArray(narration)||!narration.length||narration.length>40)throw new Error('Provide 1–40 spoken chunks with unique IDs.');
  const ids=new Set();
  for(const cue of narration){
    if(!cue||typeof cue.id!=='string'||!/^[a-z][a-z0-9_-]{0,49}$/.test(cue.id)||ids.has(cue.id)||typeof cue.text!=='string'||!cue.text.trim()||cue.text.length>4000)throw new Error('Invalid or duplicate narration chunk.');
    ids.add(cue.id);
    const pause=cue.pauseAfter??.2;if(!Number.isFinite(pause)||pause<0||pause>10)throw new Error('Invalid pauseAfter.');
  }
  const inspect=input.inspect??previous?.inspect??[];
  if(!Array.isArray(inspect)||inspect.length>8||inspect.some(s=>!ids.has(s.cue)||!Number.isFinite(s.at)||s.at<0||s.at>1))throw new Error('Inspection hints must name a narration cue and a fraction from 0 to 1.');
  return {title:title.trim(),files,narration:narration.map(c=>({id:c.id,text:c.text.trim(),pauseAfter:c.pauseAfter??.2})),inspect};
}
export function cueFrames(media,hints,limit=8) {
  const desired=hints.length?hints.map(h=>{const c=media.cues[h.cue];return (c.start+(c.end-c.start)*h.at)*media.fps}):Object.values(media.cues).map(c=>(c.start+(c.speechEnd-c.start)*.55)*media.fps);
  if(desired.length>limit){const copy=[...desired];desired.length=0;for(let i=0;i<limit;i++)desired.push(copy[Math.round(i*(copy.length-1)/(limit-1))])}
  return [...new Set(desired.map(f=>Math.max(0,Math.min(media.durationInFrames-1,Math.round(f)))))];
}
export class ModelBudget {
  constructor(limit=3){this.limit=limit;this.calls=0}
  claim(){if(this.calls>=this.limit)throw new Error('Video authoring call budget exhausted; the draft is not automatically approved.');return ++this.calls}
}
