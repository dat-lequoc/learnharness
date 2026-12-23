import React from 'react';
import starts from './cues.json';
export const C={paper:'#FFF8E9',ink:'#24223C',gray:'#696476',orange:'#FF863D',fire:'#AC3708',teal:'#08715B',mint:'#94EBBF',blue:'#4562BE',sky:'#8AA9FE',violet:'#6446BD',lilac:'#D5C6FF',sun:'#FFCD59'};
export const at=(i:number,offset=0)=>starts[i]+offset;
export const clip=(v:number)=>Math.min(1,Math.max(0,v));
export const ease=(v:number)=>clip(v)**2*(3-2*clip(v));
export const step=(t:number,a:number,d=.55)=>ease((t-a)/d);
export const lerp=(a:number,b:number,p:number)=>a+(b-a)*p;
export const arc=(v:number)=>Math.sin(Math.PI*clip(v));
export const bump=(t:number,start:number,len=.6)=>arc((t-start)/len)**2;
export const during=(t:number,a:number,b:number,d=.33)=>step(t,a,d)*(1-step(t,b,d));
export const pop=(t:number,a:number,d=.55)=>{const x=clip((t-a)/d)-1; return 1+2.55*x*x*x+1.55*x*x};
export const tr=(x:number,y:number,s=1,r=0)=>`translate(${x} ${y}) rotate(${r}) scale(${s})`;
export const col=(i:number)=>390+380*i;
type TextProps={x?:number;y?:number;size?:number;fill?:string;w?:number;space?:number;anchor?:'middle'|'start'|'end';alpha?:number;children:React.ReactNode};
export function T({x=0,y=0,size=48,fill=C.ink,w=900,space=-.6,anchor='middle',alpha=1,children}:TextProps){return <text x={x} y={y+size*.343} fill={fill} fontSize={size} opacity={alpha} textAnchor={anchor} fontWeight={w} letterSpacing={space} style={{fontVariantNumeric:'tabular-nums'}}>{children}</text>}
export function Head({t,a,b,children,fill=C.ink,y=161,size=70}:{t:number;a:number;b:number;children:React.ReactNode;fill?:string;y?:number;size?:number}){let v=during(t,a,b,.46);return v>.001?<g opacity={v} transform={tr(960,y+(1-v)*(t<b?23:-23))}><T size={size} space={-1.8} fill={fill}>{children}</T></g>:null}
export function Mark({dark=false}:{dark?:boolean}){return <g transform={tr(95,71)}><g transform="skewX(-17)">{[C.orange,C.mint,dark?C.lilac:C.violet].map((fill,i)=><rect key={i} x={i*20} y={-16} width={14} height={32} rx={5} fill={fill}/>)}</g><T x={82} size={27} space={3.2} anchor="start" fill={dark?C.paper:C.ink}>POSITIONAL EMBEDDINGS</T></g>}
export function Pair({nums,tone,x=0,y=0,scale=1,gap=81,hi=[0,0],show=[1,1],dim=[1,1]}:{nums:number[];tone:'token'|'spot'|'out';x?:number;y?:number;scale?:number;gap?:number;hi?:number[];show?:number[];dim?:number[]}){
 const fill={token:'#FFAB69',spot:C.mint,out:C.violet}[tone],ink={token:'#632400',spot:'#064F40',out:'white'}[tone];
 return <g transform={tr(x,y,scale)}>{nums.map((n,i)=><g key={i} opacity={dim[i]*clip(show[i])} transform={tr((2*i-1)*gap,0,Math.max(.001,show[i])*(1+.095*hi[i]))}>
 <rect x={-75} y={-43} width={150} height={95} rx={24} fill={C.ink} fillOpacity={.13}/><rect x={-75} y={-48} width={150} height={96} rx={24} fill={fill} stroke={tone==='out'?C.lilac:ink} strokeWidth={hi[i]*4}/><T size={58} fill={ink}>{n}</T></g>)}</g>
}
