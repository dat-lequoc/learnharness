import fs from 'node:fs/promises';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {Type} from 'typebox';
import {getCurrentTools} from '@earendil-works/pi-ai';
import {handleChatRequest} from '../../../src/server/chat-handler.ts';
import {createTeacherAgent,createProberAgent} from '../../../src/agent/teacher-agent.ts';
import {stores} from '../../../src/server/stores.ts';
import {runningTurn} from '../../../src/server/turn-runs.ts';
import {getPluginHost,pluginTransport} from '../../../src/server/plugins.ts';
import {deliverJobResult} from '../../../src/server/jobs.ts';
import {buildSubagentSteer} from '../../../src/core/contracts/jobs.ts';
import {pendingPluginQuestionOf,questionCallsOf} from '../../../src/core/native-messages.ts';
import {PATHS} from '../../../config.ts';
import {produceAnimation} from '../browser/pipeline.mjs';
import {journeyGuide} from './guide.mjs';

const root=path.resolve(import.meta.dirname,'..'),id=process.argv[2];
const native=process.argv.includes('--native');
if(!id||!/^[a-z0-9-]+$/.test(id))throw new Error('Supply a run ID.');
const directory=path.join(root,'out/journey',id);
if(path.resolve(PATHS.data)!==path.join(directory,'data'))throw new Error('A journey must use its own isolated data directory.');
await fs.mkdir(path.join(directory,'commands'),{recursive:true});await fs.mkdir(path.join(directory,'responses'),{recursive:true});
let state=JSON.parse(await fs.readFile(path.join(directory,'state.json'),'utf8').catch(()=> 'null'));
const model={provider:'openai-codex',id:'gpt-6.3-astra'};
if(!state){
  await fs.mkdir(PATHS.data,{recursive:true});
  await fs.writeFile(path.join(PATHS.data,'settings.json'),JSON.stringify({graph:{enabled:false},models:{strong:{model,thinkingLevel:'high'},cheap:{model,thinkingLevel:'high'},vision:{model,thinkingLevel:'high'}}}));
  const chat=stores.chatStore.createChat('Makemore from scratch · selective visual trial',undefined,'codelab');
  stores.chatStore.saveSettings(chat.id,{model,thinkingLevel:'high'});
  state={id,chatId:chat.id,startedAt:new Date().toISOString(),model,thinkingLevel:'high',steps:[],animations:[],requests:[],simulatedLearner:true,native};
}
if(Boolean(state.native)!==native)throw new Error('Do not change the agent factory mode of an existing journey.');
const save=()=>fs.writeFile(path.join(directory,'state.json'),JSON.stringify(state,null,2));
await save();const host=await getPluginHost();await host.setEnabled('coding-questions',true);
const elapsed=()=> (Date.now()-Date.parse(state.startedAt))/1000;
const log=item=>{appendFileSync(path.join(directory,'events.jsonl'),JSON.stringify({atSeconds:elapsed(),...item})+'\n')};
let activeStep=null,pendingArtifacts=[];
const animation={name:'submit_animation',label:'Show a playable explanation',description:'Use only on request or for a specific important conceptual sticking point that text/diagrams have not resolved. Submit self-contained HTML and a real interaction check; validates scripts and mobile/desktop display without video encoding. Reuse existing artifacts on follow-ups.',parameters:Type.Object({title:Type.String(),html:Type.String(),probe:Type.String()},{additionalProperties:false}),execute:async(toolCallId,input)=>{
  const receipt={index:state.animations.length+1,step:activeStep?.number,startedAtSeconds:elapsed(),title:input.title};state.animations.push(receipt);
  try{
    const result=await produceAnimation(input,{directory:path.join(directory,'animations',String(receipt.index))});
    Object.assign(receipt,{ok:true,readyAtSeconds:elapsed(),checks:result.report});
    pendingArtifacts.push(buildSubagentSteer({id:`${id}_animation_${receipt.index}`,kind:'demo',toolCallId},result.result));
    log({type:'animation-ready',...receipt});await save();
    return {content:[{type:'text',text:JSON.stringify({ok:true,title:input.title,artifactKind:'demo',checks:result.report,delivery:'The verified demo artifact will be attached to this turn. Teach with its actual controls; reuse it on follow-ups.'})}],details:{ok:true}};
  }catch(error){Object.assign(receipt,{ok:false,error:String(error),endedAtSeconds:elapsed()});await save();return {content:[{type:'text',text:'Animation check failed: '+String(error)}],isError:true}}
}};
const buildAgent=opts=>{
  const base=opts.engine;
  const engine={...base,streamFn:(model,context,options)=>{
    const n=state.requests.length+1;
    if(activeStep&&(activeStep.modelRequests??0)>=12)throw new Error('Per-turn diagnostic budget exceeded.');
    if(activeStep)activeStep.modelRequests=(activeStep.modelRequests??0)+1;
    const toolNames=getCurrentTools(context.messages).map(t=>t.name);
    if(opts.teaching&&(!toolNames.includes('coding_question')||!toolNames.includes('python_kernel')))throw new Error('The diagnostic adapter lost normal Code Lab tools.');
    state.requests.push({number:n,step:activeStep?.number,atSeconds:elapsed(),messageCount:context.messages.length,reasoning:base.level,toolNames});
    log({type:'model-request',number:n,step:activeStep?.number});
    return base.streamFn(model,context,{...options,maxRetries:0});
  }};
  // handleChatRequest deliberately omits plugin discovery for an injected
  // agent factory. Restore the real host contributions before adding ours.
  const original=opts.pluginContributions??host.agentContributions;
  const pluginContributions=(context,reserved)=>{
    const contribution=original?.(context,reserved)??{instructions:[],tools:[]};
    return {...contribution,instructions:[...contribution.instructions,journeyGuide],tools:[...contribution.tools,...(context.agent==='teacher'?[animation]:[])]};
  };
  const noDelegatedJob=(job)=>{stores.jobStore.updateJob(job.id,{status:'error',error:'This trial uses inline diagrams and submit_animation; no separate authoring agent.'});throw new Error('Use submit_animation or an inline diagram for this trial.');};
  const configured={...opts,engine,pluginContributions};
  const instance=opts.teaching?createTeacherAgent({chatId:state.chatId,chatStore:stores.chatStore,jobStore:stores.jobStore,spawn:noDelegatedJob,searchAvailable:false,accessMode:'read-only'},configured)
    :createProberAgent({chatId:state.chatId,chatStore:stores.chatStore,deliver:steer=>void deliverJobResult(steer),accessMode:'read-only'},configured);
  instance.subscribe(event=>{
    if(event.type==='message_update'&&event.assistantMessageEvent?.type==='text_delta'&&activeStep&&!activeStep.firstTextAtSeconds){activeStep.firstTextAtSeconds=elapsed();log({type:'first-text',step:activeStep.number})}
    if(event.type==='message_end'&&['assistant','toolResult'].includes(event.message.role)){
      const m=event.message;log({type:'message',step:activeStep?.number,role:m.role,toolName:m.toolName,isError:m.isError,content:m.content.filter(c=>['text','toolCall'].includes(c.type)),usage:m.usage,stopReason:m.stopReason,errorMessage:m.errorMessage});
    }
  });return instance;
};
function learnerView(chat,from){
  const visible=chat.messages.slice(from).flatMap(m=>m.role==='assistant'?m.content.filter(c=>c.type==='text').map(c=>c.text):m.role==='custom'&&m.customType==='subagent-steer'?[`Playable artifact: ${m.details?.result?.title??''}`]:[]);
  const plugin=pendingPluginQuestionOf(chat.messages);
  const questions=questionCallsOf(chat.messages).filter(q=>q.status==='answerable').map(q=>{
    const {correctAnswer,correctAnswers,answer,explanation,...input}=q.input??q.args??{};return {...q,input,args:undefined};
  });
  // These records are diagnostic metadata. Hidden tests and reference code
  // are not exposed to the simulated learner before it submits its answer.
  const scrub=value=>Array.isArray(value)?value.map(scrub):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>!['modelSolution','tests','correctAnswer','correctAnswers','correctIndices','correctIndex','explanation'].includes(key)).map(([k,v])=>[k,scrub(v)])):value;
  return {chatId:chat.id,text:visible,pendingPlugin:scrub(plugin),questions:scrub(questions),messageCount:chat.messages.length,tree:chat.tree??null};
}
async function submit(input){
  const before=stores.chatStore.getChat(state.chatId),from=before.messages.length;
  const step={number:state.steps.length+1,input,startedAtSeconds:elapsed(),modelRequests:0};state.steps.push(step);activeStep=step;
  try{
    const res=await handleChatRequest(new Request('http://localhost/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chatId:state.chatId,input})}),native?undefined:buildAgent);
    step.httpStatus=res.status;
    if(res.status!==200)throw new Error(await res.text());
    // The prober's normal automatic teacher handoff may start a new turn.
    const deadline=Date.now()+360000;
    for(let idle=0;idle<6;){
      if(Date.now()>deadline)throw new Error('Journey turn did not settle within six minutes.');
      const handle=runningTurn(state.chatId);
      if(handle){idle=0;await new Response(handle.subscribe()).text()}
      else{idle=native&&stores.jobStore.listJobs(state.chatId).some(job=>job.status==='running')?0:idle+1;await new Promise(r=>setTimeout(r,250))}
    }
    if(pendingArtifacts.length){
      const chat=stores.chatStore.getChat(state.chatId);
      const lastReply=chat.messages.findLastIndex(m=>m.role==='assistant');
      const lastProduction=chat.messages.findLastIndex(m=>m.role==='toolResult'&&m.toolName==='submit_animation');
      const at=lastReply>lastProduction?lastReply:chat.messages.length;
      stores.chatStore.saveMessages(state.chatId,[...chat.messages.slice(0,at),...pendingArtifacts,...chat.messages.slice(at)]);pendingArtifacts=[];
    }
    const chat=stores.chatStore.getChat(state.chatId);step.endedAtSeconds=elapsed();step.seconds=step.endedAtSeconds-step.startedAtSeconds;
    step.visible=learnerView(chat,from);step.assistantMessages=chat.messages.slice(from).filter(m=>m.role==='assistant').length;
    if(native){
      step.modelRequests=chat.messages.slice(from).filter(m=>m.role==='assistant'&&m.usage?.totalTokens>0).length;
      state.nativeJobs=stores.jobStore.listJobs(state.chatId).map(job=>({id:job.id,kind:job.kind,status:job.status,createdAt:job.createdAt,updatedAt:job.updatedAt,title:job.result?.title,error:job.error,usage:job.usage,delivery:job.delivery}));
      for(const job of stores.jobStore.listJobs(state.chatId).filter(job=>job.kind==='demo'&&job.result?.html)){
        const target=path.join(directory,'native-artifacts',job.id);await fs.mkdir(target,{recursive:true});
        await fs.writeFile(path.join(target,'index.html'),job.result.html);
        await fs.writeFile(path.join(target,'demo-result.json'),JSON.stringify(job.result,null,2));
      }
    }
    return step;
  }catch(error){step.error=String(error);step.endedAtSeconds=elapsed();return step}
  finally{activeStep=null;await save()}
}
console.log(JSON.stringify({ready:true,chatId:state.chatId,directory}));
for(;;){
  const names=(await fs.readdir(path.join(directory,'commands'))).filter(n=>/^\d+\.json$/.test(n)).sort();
  for(const name of names){
    const responsePath=path.join(directory,'responses',name);if(await fs.stat(responsePath).catch(()=>null))continue;
    const command=JSON.parse(await fs.readFile(path.join(directory,'commands',name),'utf8'));let result;
    try{
      if(command.op==='submit')result=await submit(command.input);
      else if(command.op==='state')result=learnerView(stores.chatStore.getChat(state.chatId),command.from??0);
      else if(command.op==='plugin'){
        const res=await pluginTransport.call('coding-questions',new Request('http://localhost/api/plugins/coding-questions/call',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:command.operation,input:{chatId:state.chatId,...command.input}})}));result={status:res.status,...await res.json()};
      }else if(command.op==='stop'){await save();await fs.writeFile(responsePath,JSON.stringify({stopped:true}));process.exit(0)}
      else throw new Error('Unknown command');
    }catch(error){result={error:String(error)}}
    const temp=responsePath+'.tmp';await fs.writeFile(temp,JSON.stringify(result,null,2));await fs.rename(temp,responsePath);
    console.log(JSON.stringify({command:name,ok:!result.error,seconds:elapsed()}));
  }
  await new Promise(r=>setTimeout(r,200));
}
