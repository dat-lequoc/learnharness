import fs from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {Type} from 'typebox';
import {handleChatRequest} from '../../../src/server/chat-handler.ts';
import {createTeacherAgent} from '../../../src/agent/teacher-agent.ts';
import {stores} from '../../../src/server/stores.ts';
import {runningTurn} from '../../../src/server/turn-runs.ts';
import {PATHS} from '../../../config.ts';
import {pendingPluginQuestionOf} from '../../../src/core/native-messages.ts';
import {preparePluginQuestionDismissal} from '../../../src/server/plugin-questions.ts';
import {capabilityInstruction,productionGuide} from './guide.mjs';

const boilerplate=path.resolve(import.meta.dirname,'..');
const repo=path.resolve(boilerplate,'../..');
const id=process.argv[2]??'positional-freeform-v1';
if(!/^[a-z0-9-]+$/.test(id))throw new Error('Use a simple trial ID.');
const feedbackFile=process.argv[3];
const tag=feedbackFile?path.basename(feedbackFile).replace(/\.[^.]+$/,'').replace(/[^a-zA-Z0-9-]/g,'-'):null;
const directory=path.join(boilerplate,'out/trials',id);
const workspace=path.join(directory,'project');
if(path.resolve(PATHS.data)!==path.join(directory,'data'))throw new Error('Use this trial’s isolated LH_DATA_DIR.');
const startFile=path.join(directory,tag?`followup-${tag}-started.json`:'started.json');
if(await fs.stat(startFile).catch(()=>null))throw new Error('Run exists; use a new ID or a fresh feedback filename.');
const previous=feedbackFile?JSON.parse(await fs.readFile(path.join(directory,'started.json'),'utf8')):null;
await fs.mkdir(directory,{recursive:true});
const fixture=JSON.parse(await fs.readFile(path.join(import.meta.dirname,'fixtures/positional-embedding.json'),'utf8'));
fixture.sourcePath=path.resolve(repo,fixture.sourcePath);
const raw=await fs.readFile(fixture.sourcePath,'utf8');
const original=JSON.parse(raw);
const digest=value=>createHash('sha256').update(value).digest('hex');
if(digest(raw)!==fixture.sourceSha256)throw new Error('The source changed; reverify the lesson before replaying.');
const starterPaths=['AGENTS.md','README.md','.gitignore','package.json','package-lock.json','tsconfig.json','video.settings.json','src','scripts','public','tests'];
async function snapshot(root,entries) {
  const files={};
  async function visit(relative) {
    const file=path.join(root,relative),stat=await fs.lstat(file);
    if(stat.isDirectory())for(const child of (await fs.readdir(file)).sort())await visit(path.join(relative,child));
    else if(stat.isFile())files[relative]=digest(await fs.readFile(file));
  }
  for(const item of entries)await visit(item);
  return files;
}
const scaffoldBefore=await snapshot(boilerplate,starterPaths);
if(!feedbackFile) {
  await fs.mkdir(workspace,{recursive:true});
  for(const file of starterPaths)await fs.cp(path.join(boilerplate,file),path.join(workspace,file),{recursive:true});
  await fs.symlink(path.join(boilerplate,'node_modules'),path.join(workspace,'node_modules'),'dir');
}
await fs.mkdir(PATHS.chats,{recursive:true});
const model=original.settings?.model??{provider:'openai-codex',id:'gpt-6.3-astra'};
await fs.writeFile(path.join(PATHS.data,'settings.json'),JSON.stringify({graph:{enabled:false},models:{strong:model,cheap:model,vision:model}}));
const chatId=previous?.chatId??'chat_freeform_'+id.replaceAll('-','_')+'_'+randomUUID().slice(0,8);
const record=feedbackFile?JSON.parse(await fs.readFile(path.join(PATHS.chats,chatId+'.json'),'utf8')):{...original,id:chatId,title:'Freeform video trial · '+id,messages:original.messages.slice(0,fixture.cut),turns:[],extractions:[],sideChats:[]};
if(!feedbackFile)await fs.writeFile(path.join(PATHS.chats,chatId+'.json'),JSON.stringify(record));
const pending=pendingPluginQuestionOf(record.messages);
let replayPreparation=null;
if(pending&&!feedbackFile) {
  const appends=preparePluginQuestionDismissal(record,{type:'dismiss-plugin-question',questionId:pending.questionId,occurrence:pending.occurrence});
  stores.chatStore.saveMessages(chatId,[...record.messages,...appends]);
  replayPreparation={kind:'Canonical silent dismissal in the isolated copy',appendedMessages:appends.length,questionId:pending.questionId,originalSessionModified:false};
}
const request=feedbackFile?await fs.readFile(path.resolve(feedbackFile),'utf8'):'Make a concise narrated visual explanation of positional embeddings from the lesson we just discussed. Explain it naturally so I can understand the idea, not as code being read line by line. The previous video felt static and difficult. Use the empty video boilerplate; invent your own visual story, examples, colors, typography and motion. There are no required scene templates or palettes. Keep my unfinished coding exercise unsolved and do not add another quiz. Finish the actual video, captions and HTML preview, inspect the export and report any remaining quality problems. You are authorized to author and render in the supplied workspace without another approval step.';
const guide=productionGuide({workspace,facts:fixture.facts,evidence:fixture.evidence,readme:await fs.readFile(path.join(workspace,'README.md'),'utf8'),instructions:await fs.readFile(path.join(workspace,'AGENTS.md'),'utf8')});
const started=performance.now(),publicEvents=[],requests=[],calls=[];
const receipt={id,chatId,workspace,followup:tag,sourceChat:original.id,sourceSha256:fixture.sourceSha256,sourcePrefixMessages:fixture.cut,replayPreparation,request,model,thinkingLevel:record.settings?.thinkingLevel,startedAt:new Date().toISOString()};
await fs.writeFile(startFile,JSON.stringify(receipt,null,2));
await fs.writeFile(path.join(directory,tag?`guide-${tag}.txt`:'guide.txt'),guide);
const result=value=>({content:[{type:'text',text:typeof value==='string'?value:JSON.stringify(value)}],details:{}});
const guideTool={name:'load_video_production',label:'Video production guide',description:'Load the empty video workspace, production utilities and verified facts for this requested freeform explainer. No scene template or storyboard grammar.',parameters:Type.Object({},{additionalProperties:false}),execute:async()=>{calls.push({tool:'load_video_production',seconds:(performance.now()-started)/1000});return result(guide)}};
let inspection=0;
const inspectTool={name:'inspect_video_export',label:'Inspect exported video',description:'Review actual encoded video frames, including a short interval of motion. Supply seconds within the rendered file. This inspects pictures and metadata, not narration audio.',parameters:Type.Object({input:Type.String(),times:Type.Optional(Type.Array(Type.Number({minimum:0}),{maxItems:12})),window:Type.Optional(Type.Object({start:Type.Number({minimum:0}),end:Type.Number({exclusiveMinimum:0}),fps:Type.Optional(Type.Number({minimum:.5,maximum:4}))}))},{additionalProperties:false}),execute:async(_callId,args)=>{
  const actual=await fs.realpath(path.resolve(workspace,args.input));
  if(!actual.startsWith(workspace+path.sep))throw new Error('Inspect a file within the trial workspace.');
  const media=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',actual],{encoding:'utf8'}));
  const duration=Number(media.format.duration),video=media.streams.find(s=>s.codec_type==='video');
  if(!video||!Number.isFinite(duration))throw new Error('No timed video stream.');
  const times=[...(args.times??[])];
  if(args.window){const {start,end,fps=2}=args.window;if(end<=start||end>duration)throw new Error('Invalid motion window');for(let t=start;t<end;t+=1/fps)times.push(t)}
  if(!times.length)times.push(duration*.1,duration*.35,duration*.6,duration*.85);
  if(times.length>20||times.some(t=>!Number.isFinite(t)||t<0||t>=duration))throw new Error('Request at most 20 valid sample times.');
  execFileSync('ffmpeg',['-v','error','-i',actual,'-f','null','-'],{timeout:120000,maxBuffer:1024*1024});
  const review=path.join(directory,'agent-inspection',(tag?tag+'-':'')+String(++inspection));await fs.mkdir(review,{recursive:true});
  const metadata={duration,width:video.width,height:video.height,audioPresent:media.streams.some(s=>s.codec_type==='audio'),fullyDecoded:true,times,limitation:'Ordered still samples; no listening or continuous playback review.'};
  const content=[{type:'text',text:JSON.stringify(metadata)}];
  for(const [index,time] of times.entries()) {
    const output=path.join(review,index+'.jpg');
    execFileSync('ffmpeg',['-v','error','-y','-ss',String(time),'-i',actual,'-frames:v','1','-vf','scale=1280:-2','-q:v','3',output],{timeout:30000});
    content.push({type:'text',text:'Export at '+time.toFixed(2)+' seconds'},{type:'image',mimeType:'image/jpeg',data:(await fs.readFile(output)).toString('base64')});
  }
  calls.push({tool:'inspect_video_export',seconds:(performance.now()-started)/1000,metadata});
  await fs.writeFile(path.join(review,'metadata.json'),JSON.stringify(metadata,null,2));
  return {content,details:{inspection}};
}};
function publicMessage(message) {
  if(message.role==='assistant')return {role:message.role,content:message.content.filter(c=>['text','toolCall'].includes(c.type)),usage:message.usage,stopReason:message.stopReason,errorMessage:message.errorMessage};
  if(message.role==='toolResult')return {role:message.role,toolName:message.toolName,isError:message.isError,content:message.content.filter(c=>c.type==='text')};
  return null;
}
let instance,error=null;
try {
  const ack=await handleChatRequest(new Request('http://localhost/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chatId,input:{type:'text',text:request}})}),opts=>{
    const base=opts.engine;
    const engine={...base,streamFn:(activeModel,context,options)=>{
      requests.push({atSeconds:(performance.now()-started)/1000,model:{provider:activeModel.provider,id:activeModel.id},messageCount:context.messages.length,systemCharacters:instance?.state.systemPrompt.length??null});
      console.log('Model request',requests.length,'elapsed',Math.round((performance.now()-started)/1000));
      return base.streamFn(activeModel,context,options);
    }};
    instance=createTeacherAgent({chatId,chatStore:stores.chatStore,jobStore:stores.jobStore,spawn:()=>{throw new Error('Author this requested video directly in its workspace; unrelated background jobs are not part of this trial.')},searchAvailable:false,accessMode:'workspace-write'},{...opts,engine,pluginContributions:()=>({instructions:[capabilityInstruction],tools:[guideTool,inspectTool]})});
    instance.subscribe(event=>{if(event.type==='message_end'){
      const m=publicMessage(event.message);if(!m)return;
      publicEvents.push(m);appendFileSync(path.join(directory,tag?`events-${tag}.jsonl`:'events.jsonl'),JSON.stringify({seconds:(performance.now()-started)/1000,...m})+'\n');
      console.log(m.role,m.toolName??m.content.filter(c=>c.type==='toolCall').map(c=>c.name).join(','),m.isError?'ERROR':'');
    }});
    return instance;
  });
  if(ack.status!==200)throw new Error('Chat rejected: '+await ack.text());
  const handle=runningTurn(chatId);if(handle)await new Response(handle.subscribe()).text();
} catch(e){error=String(e);console.error(error)}
const scaffoldAfter=await snapshot(boilerplate,starterPaths);
const report={...receipt,normalChatHandler:true,normalTeacherPrompt:true,experimentalPlugin:true,guideCharacters:guide.length,modelCalls:requests.length,requests,calls,inspections:inspection,endToEndSeconds:(performance.now()-started)/1000,scaffoldUnchanged:JSON.stringify(scaffoldBefore)===JSON.stringify(scaffoldAfter),sourceUnchanged:digest(await fs.readFile(fixture.sourcePath,'utf8'))===fixture.sourceSha256,scaffoldBefore,scaffoldAfter,usage:publicEvents.filter(m=>m.role==='assistant'&&m.usage).map(m=>m.usage),finalText:publicEvents.filter(m=>m.role==='assistant').flatMap(m=>m.content.filter(c=>c.type==='text').map(c=>c.text)).join('\n\n'),error};
await fs.writeFile(path.join(directory,tag?`followup-${tag}-report.json`:'live-report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({chatId,modelCalls:report.modelCalls,inspections:inspection,seconds:report.endToEndSeconds,sourceUnchanged:report.sourceUnchanged,scaffoldUnchanged:report.scaffoldUnchanged,error}));
if(error||!inspection||!report.scaffoldUnchanged||!report.sourceUnchanged)process.exitCode=1;
