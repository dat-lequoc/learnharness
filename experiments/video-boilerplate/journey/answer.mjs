// Prepare the same graded question submission as the UI, only AFTER the
// simulated learner has chosen values/text. Never choose from hidden answers.
import fs from 'node:fs/promises';
import path from 'node:path';
import {questionCallsOf} from '../../../src/core/native-messages.ts';
import {questionDisplayOptions,resolveCorrect,buildAnswer} from '../../../src/core/question-core.ts';
const [id,number,choiceFile]=process.argv.slice(2);
const run=path.resolve(import.meta.dirname,'../out/journey',id);
const state=JSON.parse(await fs.readFile(path.join(run,'state.json'),'utf8'));
const chat=JSON.parse(await fs.readFile(path.join(run,'data/chats',state.chatId+'.json'),'utf8'));
const q=questionCallsOf(chat.messages).filter(q=>q.status==='answerable').at(-1);
if(!q)throw new Error('No answerable ordinary question.');
const choice=JSON.parse(await fs.readFile(choiceFile,'utf8'));
const kind=['quiz','probe'].includes(q.tool)?'quiz':['explain','recall'].includes(q.tool)?'explain':'ask';
const {options,optionOrder}=questionDisplayOptions(q.input.options,kind,q.input.multiSelect===true,q.toolCallId);
const data={id:q.toolCallId,kind,question:q.input.question,questionType:q.input.type,mode:options.length?(q.input.multiSelect?'multi-select':'single-select'):'text',options,optionOrder,createdAt:new Date().toISOString(),...(kind==='quiz'?{correctIndices:resolveCorrect(q.input.correctAnswer,options).indices,explanation:q.input.explanation}:{}),...(kind==='explain'?{committedAnswer:q.input.committedAnswer}: {})};
const answer=buildAnswer(data,choice,q.tool);
const destination=path.join(run,'commands',number.padStart(3,'0')+'.json');
await fs.writeFile(destination,JSON.stringify({op:'submit',input:{type:'answer',toolCallId:q.toolCallId,answer}},null,2),{flag:'wx'});
console.log('Queued chosen answer for '+q.tool);
