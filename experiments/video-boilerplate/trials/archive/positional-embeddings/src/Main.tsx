import {AbsoluteFill,Audio,staticFile,useCurrentFrame,useVideoConfig} from 'remotion';
import {C,Mark,at,step} from './art';
import {Chase} from './Chase';
import {WordStage} from './WordStage';
import {Batch} from './Batch';
export function Main(){
 const {fps}=useVideoConfig(); const t=useCurrentFrame()/fps;
 const wipe=step(t,at(16,-.51),.85), bg=step(t,at(3,-.54),1);
 return <AbsoluteFill style={{background:C.paper}}>
   <Audio src={staticFile('voice.wav')}/>
   <Chase t={t}/>
   <svg width={1920} height={1080} viewBox="0 0 1920 1080" style={{position:'absolute',inset:0,fontFamily:'Lato, sans-serif'}}>
    <defs><clipPath id="close"><circle cx={1530} cy={820} r={wipe*1820}/></clipPath></defs>
    {wipe<1&&<>
     <g opacity={bg}>
     {[0,1,2].map(i=><g key={i}>
       <path d={`M-100 ${664+32*i} Q105 ${668+35*i} ${128+i*34} 1150`} stroke="#F3DCB3" strokeWidth="6" fill="none"/>
       <path d={`M2050 ${423+32*i} Q1830 ${453+34*i} ${1800+32*i} 1150`} stroke="#F3DCB3" strokeWidth="6" fill="none"/>
     </g>)}
     </g>
     <g opacity={1-step(t,at(13,-.58),.45)*(1-step(t,at(14,1.62),.44))}><Mark/></g>
     <WordStage t={t}/>
    </>}
    {wipe>0&&<g clipPath="url(#close)"><Batch t={t}/></g>}
   </svg>
 </AbsoluteFill>
}
