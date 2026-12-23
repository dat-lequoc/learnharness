import fs from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {Type} from 'typebox';
import {normalizeContext,getCurrentTools} from '@earendil-works/pi-ai';
import {handleChatRequest} from '../../../src/server/chat-handler.ts';
import {createTeacherAgent} from '../../../src/agent/teacher-agent.ts';
import {stores} from '../../../src/server/stores.ts';
import {runningTurn} from '../../../src/server/turn-runs.ts';
import {pendingPluginQuestionOf} from '../../../src/core/native-messages.ts';
import {preparePluginQuestionDismissal} from '../../../src/server/plugin-questions.ts';
import {buildSubagentSteer} from '../../../src/core/contracts/jobs.ts';
import {PATHS} from '../../../config.ts';
import {hash} from '../fast/media.mjs';
import {ModelBudget} from '../fast/contract.mjs';
import {videoMessages} from '../fast/context.mjs';
import {produceAnimation} from './pipeline.mjs';
import {browserGuide} from './guide.mjs';

const root=path.resolve(import.meta.dirname,'..'),repo=path.resolve(root,'../..');
const id=process.argv[2];if(!id||!/^[a-z0-9-]+$/.test(id))throw new Error('Supply a fresh run ID.');
const directory=path.join(root,'out/browser',id);
if(path.resolve(PATHS.data)!==path.join(directory,'data'))throw new Error('Use this run’s isolated LH_DATA_DIR.');
if(await fs.stat(path.join(directory,'started.json')).catch(()=>null))throw new Error('Run already exists.');
await fs.mkdir(directory,{recursive:true});
const fixture=JSON.parse(await fs.readFile(path.join(root,'trials/fixtures/positional-embedding.json'),'utf8'));
const sourcePath=path.resolve(repo,fixture.sourcePath),raw=await fs.readFile(sourcePath,'utf8');
if(hash(raw)!==fixture.sourceSha256)throw new Error('Refresh verified lesson facts before replaying changed source.');
const original=JSON.parse(raw),chatId='chat_animation_'+id.replaceAll('-','_')+'_'+randomUUID().slice(0,8);
const record={...original,id:chatId,title:'Browser animation · '+id,messages:original.messages.slice(0,fixture.cut),settings:{...original.settings,thinkingLevel:'high'},turns:[],extractions:[],sideChats:[]};
await fs.mkdir(PATHS.chats,{recursive:true});
await fs.writeFile(path.join(PATHS.chats,chatId+'.json'),JSON.stringify(record));
await fs.writeFile(path.join(PATHS.data,'settings.json'),JSON.stringify({graph:{enabled:false},models:{strong:record.settings.model,cheap:record.settings.model,vision:record.settings.model}}));
const pending=pendingPluginQuestionOf(record.messages);
if(pending){const additions=preparePluginQuestionDismissal(record,{type:'dismiss-plugin-question',questionId:pending.questionId,occurrence:pending.occurrence});stores.chatStore.saveMessages(chatId,[...record.messages,...additions])}
const request='Make a simple playable browser animation explaining the key idea of positional embeddings from this lesson. It must display inside LearnHarness and the Evolving Brain Android reader. The idea matters more than elaborate graphics. Keep my unfinished exercise unsolved. No MP4 or generated audio is needed. Use submit_animation; keep it self-contained and touch-friendly.';
const guide=browserGuide(fixture),started=performance.now(),elapsed=()=>(performance.now()-started)/1000;
const budget=new ModelBudget(3),requests=[],attempts=[],events=[];let latest=null,error=null;
await fs.writeFile(path.join(directory,'started.json'),JSON.stringify({id,chatId,model:record.settings.model,startedAt:new Date().toISOString(),sourceSha256:fixture.sourceSha256},null,2));
await fs.writeFile(path.join(directory,'guide.txt'),guide);
const tool={name:'submit_animation',label:'Create a playable explanation',description:'Submit complete self-contained HTML and a real interaction check. Compiles inline JavaScript, verifies actual phone/desktop rendering, and returns a native demo artifact without video encoding.',parameters:Type.Object({title:Type.String(),html:Type.String(),probe:Type.String()},{additionalProperties:false}),execute:async(toolCallId,input)=>{
  const attempt={revision:attempts.length+1,startedAtSeconds:elapsed()};attempts.push(attempt);
  try{
    const output=await produceAnimation(input,{directory:path.join(directory,'revision-'+attempt.revision)});
    latest={...output,toolCallId};Object.assign(attempt,{ok:true,readyAtSeconds:elapsed(),...output.report});
    console.log(JSON.stringify({phase:'display-ready',revision:attempt.revision,seconds:elapsed(),checksSeconds:output.report.seconds,bytes:output.report.bytes}));
    return {content:[{type:'text',text:JSON.stringify({ok:true,title:output.result.title,artifactKind:'demo',checks:output.report,delivery:'This self-contained HTML will display as an inline demo in the lesson. No MP4 is needed.'})}],details:{ok:true},isError:false};
  }catch(e){latest=null;Object.assign(attempt,{ok:false,error:String(e),endedAtSeconds:elapsed()});console.log(JSON.stringify(attempt));return {content:[{type:'text',text:'Repair the HTML: '+String(e)}],isError:true}}
}};
try{
  const ack=await handleChatRequest(new Request('http://localhost/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chatId,input:{type:'text',text:request}})}),opts=>{
    const base=opts.engine;
    const engine={...base,streamFn:(model,context,options)=>{
      const call=budget.claim(),sent=normalizeContext({messages:videoMessages(context.messages,request),systemPrompt:guide});
      if(!getCurrentTools(sent.messages).some(t=>t.name==='submit_animation'))throw new Error('Animation tool missing from transcript.');
      requests.push({call,seconds:elapsed(),messageCount:sent.messages.length,reasoning:base.level});
      console.log('Astra request',call);
      return base.streamFn(model,sent,{...options,maxTokens:12000,maxRetries:0});
    }};
    const instance=createTeacherAgent({chatId,chatStore:stores.chatStore,jobStore:stores.jobStore,spawn:()=>{throw new Error('Unexpected delegated job')},searchAvailable:false,accessMode:'read-only'},{...opts,engine,tools:{submit_animation:tool}});
    instance.subscribe(event=>{if(event.type==='message_end'&&['assistant','toolResult'].includes(event.message.role)){
      const m=event.message,item={seconds:elapsed(),role:m.role,content:m.content.filter(c=>['text','toolCall'].includes(c.type)),usage:m.usage,stopReason:m.stopReason,errorMessage:m.errorMessage};
      events.push(item);appendFileSync(path.join(directory,'events.jsonl'),JSON.stringify(item)+'\n');
    }});return instance;
  });
  if(ack.status!==200)throw new Error('Turn rejected: '+await ack.text());
  const handle=runningTurn(chatId);if(handle)await new Response(handle.subscribe()).text();
}catch(e){error=String(e)}
if(latest){
  const steer=buildSubagentSteer({id:'animation_'+id,kind:'demo',toolCallId:latest.toolCallId},latest.result);
  await fs.writeFile(path.join(directory,'artifact-message.json'),JSON.stringify(steer,null,2));
  await fs.writeFile(path.join(directory,'index.html'),latest.result.html);
  await fs.writeFile(path.join(directory,'demo-result.json'),JSON.stringify(latest.result,null,2));
}
const report={id,chatId,model:record.settings.model,thinkingLevel:'high',normalChatHandler:true,normalTeacherPrompt:true,sourceSha256:fixture.sourceSha256,sourceUnchanged:hash(await fs.readFile(sourcePath,'utf8'))===fixture.sourceSha256,modelCalls:budget.calls,requests,attempts,displayReadySeconds:attempts.find(a=>a.ok)?.readyAtSeconds??null,completedSeconds:elapsed(),usage:events.filter(e=>e.usage).map(e=>e.usage),delivered:!!latest,error};
await fs.writeFile(path.join(directory,'report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({delivered:!!latest,modelCalls:budget.calls,displayReadySeconds:report.displayReadySeconds,completedSeconds:report.completedSeconds,error}));
if(!latest)process.exitCode=1;
