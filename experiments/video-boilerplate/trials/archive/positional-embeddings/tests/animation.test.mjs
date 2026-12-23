import test from 'node:test';
import assert from 'node:assert/strict';
import {lanes} from '../src/swap.ts';
import {path,stepPoint,travel,duty} from '../src/park/gait.ts';
const {sin,cos}=Math;
// The rectangles include the drawn strokes, shadow and token connector.
function box(x,y,w,up,down,s=1){return [x-w*s,y-up*s,x+w*s,y+down*s]}
const gap=(a,b)=>Math.max(a[0]-b[2],a[1]-b[3],b[0]-a[2],b[1]-a[3]);
test('The two moving groups have clearance at every frame and subframe of the final exchange',()=>{
 let min=Infinity,above=Infinity;
 for(let k=48700;k<=51100;k++){
  const {rise,travel,catY,dogY,catScale,dogScale}=lanes(k/1000);
  const cat=box(770+760*travel,315+catY,169,75,204,catScale);
  const dog=box(1530-760*travel,315+dogY,169,75,77,dogScale);
  const chase=box(1150,315,169,75,77),today=box(390,315,169,75,77),positions=[0,534,1920,731];
  for(const obj of [cat,dog])for(const fixed of [today,chase,positions])min=Math.min(min,gap(obj,fixed));
  if(cat[2]>=chase[0] && cat[0]<=chase[2])above=Math.min(above,chase[1]-cat[3]);
  min=Math.min(min,gap(cat,dog),cat[1]);assert.ok(rise>=0&&rise<=1);
 }
 console.log('min distance across all diagram groups:',min,'px; attached pair over chase:',above,'px');
 assert.ok(min>=13 && above>=25);
});
test('The pose follows the same continuous 3D turn and the paws are planted during stance',()=>{
 let worst=0, checks=0;
 for(const stride of [2.72,3.014])for(const f of [-1,1])for(const side of [-1,1])for(let frame=0;frame<230;frame++){
  const s=travel(frame/30),phase=s/stride+(stride===2.72?.1:.63)-(f>0?.406:0)-(side>0?.127:0);
  const world=(d)=>{
   const a=path(s+d),p=stepPoint(s+d,phase+d/stride,stride,f,side,false);
   return [a.x+cos(a.a)*p.x-sin(a.a)*p.z,p.y,a.z+sin(a.a)*p.x+cos(a.a)*p.z];
  };
  const v=world(0);assert.ok(v.every(Number.isFinite)&&v[1]>=.1039);
  if(phase-Math.floor(phase)<duty-.05){const other=world(.05*stride);worst=Math.max(worst,...v.map((n,i)=>Math.abs(n-other[i])));checks++}
 }
 console.log('world-space contact checks:',checks,'worst error:',worst);assert.ok(checks>300 && worst<1e-10);
});
