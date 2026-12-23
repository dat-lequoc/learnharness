import {C,T,Mark,Head,step,during,tr,at,lerp,bump,pop,clip} from './art';
const samples=[[10899,2138,257,7026],[15632,438,2016,257]];
const gridX=(i:number)=>480+351*i;
const gridY=(i:number)=>463+181*i;
// The small rectangular marks count components. Their heights are illustrative, not sampled weights.
function Ribbon({t,row}:{t:number;row:number}){
 const draw=step(t,at(17,.99+row*.2),1.86),readout=Math.round(draw*256);
 const left=566,top=400+row*253;
 const flow=step(t,at(18,-.04),1.52);
 return <g transform={tr(left,top)} opacity={step(t,at(17,.8))}>
   <path d="M-85 0 H-20 M-38 -14 L-20 0 -38 14" stroke={C.lilac} strokeWidth={6} fill="none" strokeLinecap="round"/>
   <rect x={0} y={-87} width={1100} height={174} rx={30} stroke={C.lilac} fill="#383153" strokeWidth={3}/>
   {Array.from({length:256},(_,k)=>{
    if(k>=readout)return null;
    const i=k%64,j=Math.floor(k/64),h=6+((i*(j+5)+row*11+j*7+i*i+row*i*3)%25),lit=bump(flow,i/84,.24);
    return <rect key={k} x={24+16.5*i} y={34*(j-1.5)-h/2} width={11.2} height={h} rx={4} fill={lit>.14?'#FFF6D9':C.lilac} opacity={.52+.47*h/29}/>
   })}
   <T x={1170} y={0} size={47} fill={C.lilac}>{readout}</T>
 </g>
}
export function Batch({t}:{t:number}){
 const clock=at(16), color=step(t,clock+.66,.77), locate=step(t,clock+2.08,.66), isolate=step(t,at(17,-.21),1.24), off=1-step(isolate,0,.21),wrap=at(18);
 const token=bump(t,wrap+1.99,.92), spot=bump(t,wrap+2.92,1.04);
 return <>
  <rect width={1920} height={1080} fill={C.ink}/><Mark dark/>
  <Head a={clock-.25} b={at(17,-.29)} t={t} fill={C.paper} y={182}>Two samples from your batch</Head>
  <Head a={at(17,.2)} b={wrap-.34} t={t} fill={C.paper} y={181}>256 numbers in each input vector</Head>
  <Head a={wrap+.15} b={wrap+8} t={t} fill={C.paper} y={177}>One vector, two clues</Head>
  <g opacity={off}>
   {[0,1,2,3].map(i=><g key={i} transform={tr(gridX(i),310,1+.15*bump(t,clock+1.96+.39*(i-2),1))}>
      <T size={42} fill={i>=2&&locate>.1?C.mint:'#D8D3E7'}>Position {i}</T>
   </g>)}
   {[0,1].map(i=><g key={i}><T x={226} y={gridY(i)} size={41} fill={C.paper}> {i?'B':'A'} </T>
    <path d={i===0?`M${gridX(2)} 351 V391`:`M${gridX(3)} 351 h176 v204 h-176 v17`} fill="none" stroke={C.mint} strokeWidth={5} strokeDasharray="12 10" strokeDashoffset={-36*t} opacity={locate}/>
   </g>)}
  </g>
  {samples.map((sample,row)=>sample.map((n,i)=>{
   const active=n===257, x=lerp(gridX(i),300,step(isolate,.18,.82)),y=lerp(gridY(row),400+253*row-48,isolate);
   const fade=step(t,clock-.28+.07*i+.14*row,.52);
   const s=active?1+.13*bump(t,clock+.88+row*.19,.78)+token*.075:1;
   return <g key={`${i}_${row}`} transform={tr(x,y+(1-fade)*72,s)} opacity={fade*(active?1:off*(1-color*.55))}>
    <rect x={-153} width={306} y={-68+isolate*18} height={136-36*isolate} rx={26} fill="#48455F"/>
    {active&&<rect x={-153} width={306} y={-68+isolate*18} height={136-36*isolate} rx={26} fill="#FFAB69" opacity={color}/>}
    <T size={active?70-19*isolate:62} fill={active&&color>.5?'#5F260B':C.paper}>{active&&isolate>.45?'Token 257':n}</T>
   </g>
  }))}
  <g opacity={off*locate}><T x={960} y={835} size={54} fill={C.mint}>Same token. Different positions.</T></g>
  {[0,1].map(row=><g key={row}>
   <g transform={tr(300,400+row*253+64,1+.075*spot)} opacity={step(isolate,.9,.1)}>
    <rect x={-153} y={-48} rx={26} width={306} height={96} fill={C.mint}/><T size={47} fill={'#064F40'}>Position {row+2}</T>
   </g>
   <Ribbon t={t} row={row}/>
  </g>)}
  <g opacity={during(t,at(17,1.51),wrap-.12,.4)}><T x={1116} y={814} fill={'#D3CBE9'} size={33} w={700}>Illustration · one mark per number</T></g>
  <g transform={tr(960,836)}>
   <g opacity={step(t,wrap+1.78,.46)} transform={tr(-260,0,1+.11*token)}><T size={61} fill="#FFAB69">Which token?</T></g>
   <g opacity={step(t,wrap+2.75,.46)} transform={tr(260,0,1+.11*spot)}><T size={61} fill={C.mint}>Which position?</T></g>
  </g>
 </>
}
