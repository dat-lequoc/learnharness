import {C,Head,T,Pair,col,at,step,clip,during,tr,bump,lerp,pop,arc} from './art';
import {lanes} from './swap';

// Two-component illustration. Positional values are fixed in slot coordinates.
const token=[1,2];
const locations=[[.5,.1],[.1,.3],[.2,.6],[.7,.2]];
const combined=(index:number)=>token.map((n,j)=>+(n+locations[index][j]).toFixed(1));
const numberSize=1.58;
function CondensedSum({t,focus}:{t:number;focus:number}){
 const phase=step(t,at(11,-.3),.62), sum0=at(12,.06),sum1=at(12,1.77);
 const q=[sum0,sum1].map(s=>step(t,s+.5,.78));
 const bright=[sum0,sum1].map((s,i)=>during(t,s-.15,s+1.26,.3)+.56*bump(t,at(11,.15+i*.76),1.2));
 return <g opacity={step(focus,.85,.15)}>
  <g opacity={phase}>
  {bright.map((alpha,i)=><g key={i} transform={tr(960+(i*2-1)*81*numberSize,0)}>
    <rect x={-124} y={218} rx={40} width={248} height={640} fill={C.sun} opacity={alpha*.38}/>
    <path d="M0 320 V747" stroke={C.violet} strokeWidth={5} strokeDasharray="10 10" opacity={alpha*.75} strokeDashoffset={-90*t}/>
    {[0,1].map(j=><circle key={j} cy={lerp(319+213*j,755,q[i])} r={19} fill={j?C.teal:C.fire} opacity={arc(q[i])}/>)}
  </g>)}
  <T x={632} y={534} size={86}>+</T>
  <path d="M576 644 H1240" pathLength={1} strokeDasharray={1} strokeDashoffset={1-phase} strokeLinecap="round" stroke={C.ink} strokeWidth={6}/>
  <g opacity={step(t,sum0,.45)}><T anchor="end" x={557} y={756} size={53} fill={C.violet}>Input</T></g>
  <Pair x={960} y={756} scale={numberSize} nums={combined(1)} tone="out" show={[pop(t,sum0+.88),pop(t,sum1+.88)]}/>
  </g>
  <g opacity={1-phase}>
   <g opacity={during(t,at(10,-.44),at(10,1.4))}>
    <T x={456} y={709} size={47} fill={C.teal}>A label</T>
    <path d="M470 655 Q477 621 532 608l-17 20 M532 608l-24 -9" fill="none" stroke={C.teal} strokeWidth={5} strokeLinejoin="round" strokeLinecap="round"/>
   </g>
   <g opacity={step(t,at(10,1.5))}>
    <path d="M1243 530h97m-97 0l23 -16m-23 16l23 16" fill="none" stroke={C.teal} strokeWidth={5} strokeLinecap="round"/>
    <T anchor="start" x={1368} y={530} size={49} fill={C.teal}>Stored numbers</T>
   </g>
  </g>
 </g>
}
export function WordStage({t}:{t:number}){
 const fly=(start:number,dur:number)=>{const u=clip((t-start)/dur);return step(u,0,.24)*step(1-u,0,.24)};
 const drift=(start:number,dur:number)=>step(t,start+.13*dur,dur*.74);
 const lane=lanes(t);
 const split=step(t,at(3,-.34),1), first=drift(at(1,-.16),1.06), second=drift(at(5,-.01),1.46),third=lane.travel,
       watch=step(t,at(3,2.05),.77), positions=step(t,at(7,-.24),1.26),focus=during(t,at(9,2.44),at(13,-.35),.96),
       sum=step(t,at(11,-.27),.7), reveal=step(t,at(4,.38),.71),
       expand=step(t,at(13,-.35),.96), last=step(t,at(15,-.06),.87);
 const xCat=1+2*(first-second+third),xDog=4-xCat, up=fly(at(1,-.16),1.06),over=fly(at(5,-.01),1.46),back=lane.rise;
 const y=188+split*252-reveal*60-positions*65;
 const badge=during(t,at(4,2.2),at(16,-.6))*(1-during(t,at(13,-.55),at(14,1.82)));
 const titleFade=step(t,at(3,-.49),.9);
 const grow=step(focus,.53,.47);
 const tokY=lerp(y+151,321,grow),posY=lerp(601,534,grow);
 const zoomX=lerp(col(1),960,focus);
 const eq=[at(12,.06),at(12,1.77)].map(s=>during(t,s-.16,s+1.26,.33));
 const blink=[at(10,3.35),at(10,4.53)].map((n,j)=>bump(t,n,.83)+.47*eq[j]);
 const posLight=during(t,at(9,-.01),at(9,1.42)),on1=step(t,at(9,.96),.68),on3=step(t,at(14,1.17),.76);
 const caption=(a:number,b:number,s:string,c=C.ink)=> <Head t={t} a={a} b={b} y={a>=17&&a<23?137:161} fill={c}>{s}</Head>;
 return <>
  <g opacity={badge}><T x={1824} y={70} size={27} space={2} anchor="end" fill={C.gray}>TWO-NUMBER EXAMPLE</T></g>
  {caption(at(3,-.05),at(4,-.45),'One word per token')}
  {caption(at(4),at(5,-.48),'Token embedding',C.fire)}
  {caption(at(5,1.21),at(6,-.31),'Same word, same numbers',C.fire)}
  {caption(at(6,.03),at(7,-.2),'Where did “cats” land?')}
  {caption(at(7,.27),at(8,-.3),'GPT-2 learns a list for each spot',C.teal)}
  {caption(at(8,.13),at(11,-.43),'Positional embedding',C.teal)}
  {caption(at(11,.06),at(13,-.5),'Add matching numbers')}
  {caption(at(14,1.83),at(15,-.13),'The green numbers stay put',C.teal)}
  {caption(at(15,.26),at(16,-.24),'Same token, different input',C.violet)}
  <CondensedSum t={t} focus={focus}/>
  {/* Stationary track and the fixed position embeddings. */}
  {[0,1,2,3].map((i)=>{
    const selected=i===1, entrance=at(7,1.29+.39*i),rise=pop(t,entrance,.68);
    const on=selected?on1*(1-on3):i===3?on3:i===0?posLight:0;
    const spotAlpha=1-.47*(1-on)*Math.max(posLight,on1)*(1-during(t,at(13,-.02),at(15,-.68),.61));
    const x=selected?zoomX:col(i)+(i<1?-1:1)*focus*620;
    const a=selected?1:1-step(focus,0,.25);
    const ping=bump(t,at(14,2.12+i*.28),.96);
    const showSlot=during(t,at(6,.39+.18*i),at(7,1.08+.39*i),.68);
    const stretch=1+(numberSize-1)*grow;
    return <g key={i} opacity={a}>
      <g opacity={showSlot} transform={tr(col(i),y+330)}>
       <path d="M-151 -45 V-13 Q-151 10 -130 10 H130 Q151 10 151 -13 V-45" stroke={C.teal} strokeLinecap="round" strokeWidth={6} strokeDasharray="13 14" fill="none"/>
       {selected&&<T y={-55} size={84} fill={C.teal}>?</T>}
      </g>
      {rise>0&&<g opacity={spotAlpha*clip(rise)} transform={tr(x,posY+(1-rise)*84)}>
        <rect x={-171} y={-63} rx={31} width={342} height={188} fill={C.mint} fillOpacity={.26} stroke={C.teal} opacity={(1-step(focus,.02,.44))*(.27+on*.73+ping*.64)} strokeWidth={3+on*2}/>
        <Pair nums={locations[i]} tone="spot" scale={stretch} hi={selected?blink:[0,0]}/>
        <g transform={tr(-513*step(focus,.16,.64),lerp(85,0,focus),(1+.34*focus)*(1+.135*(selected?bump(t,at(10),1):i===0?posLight:0)))}>
         <T size={39} fill={C.teal} alpha={1-.99*during(focus,.018,.69,.21)}>Position {i}</T>
        </g>
      </g>}
    </g>
  })}
  {/* The word and its numbers share one moving parent. The mint pairs do not. */}
  {[0,2,3,1].map(i=>{
   const cat=i===1,dog=i===3,phrase=['Today','cats','chase','dogs'][i];
   const slot=cat?xCat:dog?xDog:i;
   const dy=cat?-102*up+218*over+lane.catY+focus:dog?104*up-164*over+lane.dogY:0;
   const flyScale=(1-.24*up-.10*over)*(cat?lane.catScale:dog?lane.dogScale:1);
   const relY=dy-(cat?151*(1-flyScale):0);
   const chatter=[.28,.73,1.17,1.57][i];
   const beat=bump(t,chatter,.47)+bump(t,at(1,([.1,1.21,.81,.39][i])),.52);
   const dim=cat?1:1-watch*(.53-.31*Math.max(over,back)-.23*during(t,at(13,-.12),at(14,1.56)));
   const alpha=dim*(cat?1:1-step(focus,0,.25));
   const xBase=cat?lerp(col(slot),444,step(focus,.03,.56)):col(slot)+focus*(i===0?-620:460);
   const x=lerp(960+(slot-1.5)*336,xBase,titleFade);
   const size=lerp(109,85,split)-watch*(cat?0:10)-focus*11;
   const wave=cat?bump(t,at(3,2.27),.96):0;
   const tile=step(t,at(3,-.25+i*.14),.51);
   const color=cat?C.fire:dog?C.blue:C.ink;
   return <g opacity={alpha} key={i}>
    <g transform={tr(x,y+dy,flyScale*(1+.08*beat+.07*wave),cat?4*over:dog?-4*over:0)}>
     <g opacity={tile} transform={tr(0,0,.9+.1*pop(t,at(3,-.25+i*.14),.51))}>
      <rect x={-166+focus*31} width={332-62*focus} y={-66} height={142} rx={31} fill={C.ink} opacity={.11}/>
      <rect x={-166+focus*31} width={332-62*focus} y={-72} height={140} rx={31} fill={cat?'#FFE4C8':dog?'#E4EBFF':'#FFFDF8'} stroke={cat?C.orange:dog?C.sky:'#CAC2B5'} strokeWidth={5}/>
     </g>
     <T size={size} space={-2.6} fill={color}>{phrase}</T>
     {(cat||dog)&&<path d="M-106 79Q-5 66 107 80" stroke={cat?C.orange:C.sky} strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1-step(t,chatter-.22,.33)} opacity={(1-up)*(1-tile)} strokeWidth={13} fill="none"/>}
    </g>
    {cat&&reveal>0&&<g transform={tr(lerp(col(xCat),960,focus),tokY+relY,flyScale)}>
     <g opacity={(1-step(focus,0,.15))*reveal}><path d="M0 -86 V-44" stroke={C.orange} strokeWidth={9}/><circle cy={-84} r={9} fill={C.orange}/></g>
     <Pair nums={token} tone="token" scale={1+(numberSize-1)*grow} show={[pop(t,at(4,.72),.74),pop(t,at(4,1.14),.74)]} hi={[bump(t,at(4,2.94),.72)+eq[0]*.58,bump(t,at(4,3.28),.72)+eq[1]*.58]}/>
    </g>}
   </g>
  })}
  <g opacity={during(t,at(4,1.75),at(5,-.51),.45)}><T x={1530} y={671} fill={C.fire} size={41}>One list for “cats”</T></g>
  <g opacity={during(t,at(5,1.31),at(6,-.32))}><T x={770} y={671} fill={C.fire} size={41}>Still the same list</T></g>
  {expand>0&&<g opacity={step(expand,.68,.32)}>
    {[1,3].map(i=>{
     const from=i===1;const v=from?1-step(t,at(14,-.33),.47)+step(t,at(15,.14),.47):step(t,at(15,.15),.67);
     const width=from?1-.17*last:1;
     return <g key={i} transform={tr(col(i),823,width)} opacity={v}>
       <Pair tone="out" nums={combined(i)} show={from?[1,1]:[pop(t,at(15,.3),.71),pop(t,at(15,.7),.71)]}/>
       <g opacity={from?last:step(t,at(15,.42))}><T x={-190} y={0} size={41} anchor="end" fill={C.violet}>{from?'Before':'Now'}</T></g>
       <path d="M0 -101v40m-15 -13L0 -58 15 -74" stroke={C.violet} strokeWidth={5} strokeLinecap="round" fill="none" opacity={from?1-last:1}/>
     </g>})}
  </g>}
 </>
}
