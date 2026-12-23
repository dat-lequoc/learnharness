import fs from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Type} from 'typebox';
import {normalizeContext,getCurrentTools,getCurrentSystemPrompt} from '@earendil-works/pi-ai';
import {handleChatRequest} from '../../../src/server/chat-handler.ts';
import {createTeacherAgent} from '../../../src/agent/teacher-agent.ts';
import {stores} from '../../../src/server/stores.ts';
import {runningTurn} from '../../../src/server/turn-runs.ts';
import {pendingPluginQuestionOf} from '../../../src/core/native-messages.ts';
import {preparePluginQuestionDismissal} from '../../../src/server/plugin-questions.ts';
import {PATHS} from '../../../config.ts';
import {FastProduction} from './pipeline.mjs';
import {ModelBudget} from './contract.mjs';
import {hash} from './media.mjs';
import {fastGuide} from './guide.mjs';
import {videoMessages} from './context.mjs';

const root=path.resolve(import.meta.dirname,'..'),repo=path.resolve(root,'../..');
const id=process.argv[2]??'positional-fast-v1';
if(!/^[a-z0-9-]+$/.test(id))throw new Error('Invalid run ID.');
const directory=path.join(root,'out/fast',id);
if(path.resolve(PATHS.data)!==path.join(directory,'data'))throw new Error('Use this run’s isolated LH_DATA_DIR.');
const publicRoot=process.env.VIDEO_PREVIEW_ROOT;
if(!publicRoot)throw new Error('Set VIDEO_PREVIEW_ROOT to the existing server root; do not change preview ports.');
const url=new URL('fast/'+id+'/',process.env.VIDEO_PREVIEW_URL??'http://localhost:44762/').href;
if(await fs.stat(path.join(directory,'started.json')).catch(()=>null))throw new Error('This run already exists.');
await fs.mkdir(directory,{recursive:true});
const fixture=JSON.parse(await fs.readFile(path.join(root,'trials/fixtures/positional-embedding.json'),'utf8'));
const sourcePath=path.resolve(repo,fixture.sourcePath),sourceRaw=await fs.readFile(sourcePath,'utf8');
if(hash(sourceRaw)!==fixture.sourceSha256)throw new Error('Source changed; refresh the verified lesson evidence.');
const original=JSON.parse(sourceRaw),chatId='chat_fast_'+id.replaceAll('-','_')+'_'+randomUUID().slice(0,8);
const thinkingLevel=process.env.VIDEO_THINKING??original.settings.thinkingLevel;
if(!['off','minimal','low','medium','high','xhigh'].includes(thinkingLevel))throw new Error('Invalid VIDEO_THINKING.');
const contextMode=process.env.VIDEO_CONTEXT??'full';
if(!['full','lesson'].includes(contextMode))throw new Error('Invalid VIDEO_CONTEXT.');
const reviewMode=process.env.VIDEO_REVIEW_MODE??'renderer';
if(!['renderer','player'].includes(reviewMode))throw new Error('Invalid VIDEO_REVIEW_MODE.');
if(!['1080','720','540'].includes(process.env.VIDEO_RENDER_HEIGHT??'1080'))throw new Error('Invalid VIDEO_RENDER_HEIGHT.');
const renderScale=process.env.VIDEO_RENDER_HEIGHT==='720'?2/3:process.env.VIDEO_RENDER_HEIGHT==='540'?.5:1;
const record={...original,settings:{...original.settings,thinkingLevel},id:chatId,title:'Bounded video trial · '+id,messages:original.messages.slice(0,fixture.cut),turns:[],extractions:[],sideChats:[]};
await fs.mkdir(PATHS.chats,{recursive:true});
await fs.writeFile(path.join(PATHS.chats,chatId+'.json'),JSON.stringify(record));
const model=original.settings.model;
await fs.writeFile(path.join(PATHS.data,'settings.json'),JSON.stringify({graph:{enabled:false},models:{strong:model,cheap:model,vision:model}}));
const pending=pendingPluginQuestionOf(record.messages);
if(pending){const additions=preparePluginQuestionDismissal(record,{type:'dismiss-plugin-question',questionId:pending.questionId,occurrence:pending.occurrence});stores.chatStore.saveMessages(chatId,[...record.messages,...additions])}
const guide=fastGuide(fixture,await fs.readFile(path.join(import.meta.dirname,'runtime.tsx'),'utf8'));
const started=performance.now(),budget=new ModelBudget(3),requests=[],events=[];
const receipt={id,chatId,sourceChat:original.id,sourceSha256:fixture.sourceSha256,model,thinkingLevel,contextMode,reviewMode,renderScale,normalChatHandler:true,normalTeacherPrompt:true,explicitVideoOnlyToolRegistry:true,callBudget:3,previewUrl:url,startedAt:new Date().toISOString()};
await fs.writeFile(path.join(directory,'started.json'),JSON.stringify(receipt,null,2));
await fs.writeFile(path.join(directory,'guide.txt'),guide);
const progress=event=>{const data={...event,seconds:(performance.now()-started)/1000};appendFileSync(path.join(directory,'progress.jsonl'),JSON.stringify(data)+'\n');console.log(JSON.stringify(data))};
const production=new FastProduction({directory:path.join(directory,'production'),publicDirectory:path.join(publicRoot,'fast',id),url,socketPath:process.env.KOKORO_SOCKET,voiceKey:process.env.KOKORO_CACHE_KEY,reviewMode,renderScale,onProgress:progress});
const schema=Type.Object({
  title:Type.Optional(Type.String()),
  files:Type.Array(Type.Object({path:Type.String(),content:Type.Union([Type.String(),Type.Null()])},{additionalProperties:false})),
  narration:Type.Optional(Type.Array(Type.Object({id:Type.String(),text:Type.String(),pauseAfter:Type.Optional(Type.Number({minimum:0,maximum:10}))},{additionalProperties:false}))),
  inspect:Type.Optional(Type.Array(Type.Object({cue:Type.String(),at:Type.Number({minimum:0,maximum:1})},{additionalProperties:false}),{maxItems:8}))
},{additionalProperties:false});
const tool={name:'submit_video',label:'Produce a video',description:'Submit unrestricted React/Three.js source and narration once. Production automatically synthesizes, compiles, creates a watchable preview, and returns rendered evidence for review. For repairs, send only changed source files; unchanged narration is cached.',parameters:schema,execute:async(_callId,input)=>{
  const result=await production.submit(input);
  const {images=[],motionImages=[],...details}=result;
  const content=[{type:'text',text:JSON.stringify(details)}];
  if(result.ok){
    for(const sample of [...images,...motionImages])content.push({type:'text',text:`${motionImages.includes(sample)?'Encoded motion':'Composition'} sample at ${sample.seconds.toFixed(2)} seconds`},{type:'image',mimeType:'image/jpeg',data:(await fs.readFile(sample.path)).toString('base64')});
  }
  return {content,details:{revision:result.revision,ok:result.ok},isError:!result.ok};
}};
const request='Make a polished, concise narrated visual explanation of positional embeddings from this lesson. Explain the idea naturally, with meaningful motion, not a code walkthrough or static slides. Aim for approximately one minute and invent your own visual treatment. Keep my unfinished exercise unsolved. Use the automatic production tool and review its output. The requested efficiency target is at most three actual Astra requests for authoring, review and any repair.';
let error=null,instance;
try {
  const ack=await handleChatRequest(new Request('http://localhost/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chatId,input:{type:'text',text:request}})}),opts=>{
    const base=opts.engine;
    const engine={...base,streamFn:(activeModel,context,options)=>{
      const call=budget.claim();const sent=normalizeContext({messages:contextMode==='lesson'?videoMessages(context.messages,request):context.messages,systemPrompt:guide});
      const names=getCurrentTools(sent.messages).map(t=>t.name);
      if(!names.includes('submit_video'))throw new Error('Video production tool missing from normalized context.');
      requests.push({call,atSeconds:(performance.now()-started)/1000,model:{provider:activeModel.provider,id:activeModel.id},reasoning:base.level,toolNames:names,originalMessageCount:context.messages.length,messageCount:sent.messages.length,systemCharacters:getCurrentSystemPrompt(sent.messages).length});
      console.log('Astra request',call);return base.streamFn(activeModel,sent,{...options,maxTokens:20000,maxRetries:0,onPayload:async(payload,target)=>{
        const outgoing=await options?.onPayload?.(payload,target)??payload;
        const declarations=[...(outgoing.tools??[]),...(outgoing.input??[]).filter(item=>item.type==='additional_tools').flatMap(item=>item.tools??[])];
        const names=declarations.map(t=>t.name??t.function?.name);
        progress({phase:'request-tools',call,toolNames:names});
        if(!names.includes('submit_video')){requests.at(-1).blockedBeforeDispatch=true;throw new Error('Video production tool missing from provider payload.')}
        return outgoing;
      }});
    }};
    instance=createTeacherAgent({chatId,chatStore:stores.chatStore,jobStore:stores.jobStore,spawn:()=>{throw new Error('Unexpected extra agent job')},searchAvailable:false,accessMode:'read-only'},{...opts,engine,tools:{submit_video:tool}});
    instance.subscribe(event=>{if(event.type==='message_end'){
      const message=event.message;if(!['assistant','toolResult'].includes(message.role))return;
      const content=message.content.filter(c=>message.role==='assistant'?['text','toolCall'].includes(c.type):c.type==='text');
      const item={seconds:(performance.now()-started)/1000,role:message.role,toolName:message.toolName,content,usage:message.usage,stopReason:message.stopReason,errorMessage:message.errorMessage,isError:message.isError};
      events.push(item);appendFileSync(path.join(directory,'events.jsonl'),JSON.stringify(item)+'\n');
    }});
    return instance;
  });
  if(ack.status!==200)throw new Error('Live turn rejected: '+await ack.text());
  const handle=runningTurn(chatId);if(handle)await new Response(handle.subscribe()).text();
} catch(e){error=String(e);console.error(error)}
const finalMessage=events.filter(e=>e.role==='assistant').at(-1);
const finalText=finalMessage?.content.filter(c=>c.type==='text').map(c=>c.text).join('\n')??'';
const approved=!error&&!!production.revisions.at(-1)?.ok&&/^REVIEW: APPROVED(?:\r?\n|$)/.test(finalText)&&!finalMessage?.content.some(c=>c.type==='toolCall');
const report={...receipt,modelCalls:budget.calls,requests,revisions:production.revisions,approved,approvedPreviewSeconds:approved?(performance.now()-started)/1000:null,firstPreviewSeconds:production.revisions.find(r=>r.previewReadyAtSeconds)?.previewReadyAtSeconds??null,liveTurnSeconds:(performance.now()-started)/1000,usage:events.filter(e=>e.usage).map(e=>e.usage),speechRequests:production.revisions.reduce((n,r)=>n+(r.speechRequests??0),0),speechCacheHits:production.revisions.reduce((n,r)=>n+(r.speechCacheHits??0),0),sourceUnchanged:hash(await fs.readFile(sourcePath,'utf8'))===fixture.sourceSha256,finalText,error};
await fs.writeFile(path.join(directory,'live-report.json'),JSON.stringify(report,null,2));
if(approved){
  try {report.export=await production.export();report.completedSeconds=(performance.now()-started)/1000}
  catch(e){report.exportError=String(e);await production.status('export-error','Preview is ready; the download could not be prepared');process.exitCode=1}
} else {await production.status('needs-review','This draft needs another review');process.exitCode=1}
await fs.writeFile(path.join(directory,'live-report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({modelCalls:report.modelCalls,approved,firstPreviewSeconds:report.firstPreviewSeconds,approvedPreviewSeconds:report.approvedPreviewSeconds,completedSeconds:report.completedSeconds,error:report.error,exportError:report.exportError}));
