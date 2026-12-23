import * as T from 'three';
import {Clay,group,V,connect,paint as c} from './solids';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
// All fixed three-dimensional set pieces are aggregated by finish to keep
// draw calls small under software WebGL. There are no image assets.
function bake(g:T.Group,scene:T.Scene){
 const bins=new Map<T.Material,T.BufferGeometry[]>();
 g.updateMatrixWorld(true);
 g.traverse(n=>{if(n instanceof T.Mesh){
   const geo=n.geometry.clone().applyMatrix4(n.matrixWorld);
   if(!bins.has(n.material))bins.set(n.material,[]);bins.get(n.material)!.push(geo);
 }});
 for(const [mat,items] of bins){
   const mesh=new T.Mesh(mergeGeometries(items),mat);mesh.name='Park • set piece';scene.add(mesh);
   items.forEach(i=>i.dispose());
 }
}
export function park(scene:T.Scene,m:Clay){
 scene.background=new T.Color(0xa6ddf5);scene.fog=new T.Fog(0xd2edee,13.9,30);
 const ground=m.box(scene,0xebb876,[-11,-.095,0],[54,.19,7]);ground.receiveShadow=true;ground.castShadow=false;
 const g=new T.Group();let seed=560;
 function rand(){seed=(1664525*seed+1013904223)>>>0;return seed/4294967296}
 function pebble(color:number,x:number,y:number,z:number,a:number,b:number,d:number){return m.ball(g,color,[x,y,z],[a,b,d],true)}
 m.box(g,0x6dc687,[-11,-.18,-12],[62,.46,17]);m.box(g,0x8bd57b,[-11,-.184,6],[62,.48,5]);
 // Track markers and pale pebbles reveal stride and camera direction.
 for(let i=-31;i<=13;i++){
   for(const z of [-2.79,2.79])m.box(g,0xffe3a2,[i,.007,z],[.58,.012,.078]);
   for(let k=0;k<4;k++)pebble(k%2?0xe3ab6f:0xfed697,i+rand(),.001,rand()*6.68-3.34,.055+.11*rand(),.009,.025+.03*rand());
 }
 // Fence rails with little brass pegs, set behind the path.
 for(const y of [.28,.58])m.box(g,0xf4d295,[-10,y,-4.93],[50,.107,.116]);
 for(let i=-20;i<10;i++){
   m.box(g,0xe5ae72,[1.54*i,.39,-4.83],[.15,.84,.145]);
   m.ball(g,0xffce7d,[1.54*i,.819,-4.83],[.105,.097,.105],true);
   for(const y of [.28,.58])pebble(0xb16f46,1.54*i,y,-4.748,.033,.033,.012);
 }
 for(let i=-8;i<=4;i++){
   pebble(i%2?0x59aea5:0x6fbea7,i*4.7,-.42,-12-rand()*3,5,2.82+rand()*2.7,3);
   const x=i*6+2,y=4.2+1.25*rand();
   for(const k of [-1,0,1])pebble(0xfffbec,x+.62*k,y-Math.abs(k)*.22,-11,1.02-k*.23,k?.4:.81,.63);
 }
 for(let i=-9;i<=4;i++){
   const x=i*5.2+2.4*rand(),z=-7.15-rand()*2.35,h=2.08+rand()*1.83;
   const trunk=m.rod(g,0x985644,.14);trunk.position.set(x,h/2,z);trunk.scale.y=h;
   for(const side of [-1,1]){
     connect(m.rod(g,0x985644,.086),V(x,h*.4,z),V(x+.64*side,h*.86,z));
     pebble(i%2?0x46aa76:0x42a27e,x+.56*side,h-.19,z,.75,.77,.8);
   }
   pebble(i%2?0x77c758:0x6fc894,x,h+.37,z-.04,.93,1.06+rand()*.65,.85);
   for(let j=0;j<4;j++)pebble(0xff8845,x+Math.sin(j*3.8)*.64,h+.39+Math.cos(j*1.6)*.51,z+.78,.097,.11,.097);
 }
 for(let k=-18;k<10;k++) {
   for(const z of [3.9,4.84,5.78])m.box(g,0x81cc75,[k*2.7,.056,z],[1.35,.015,.94]).position.x+=(z-3.9)*1.44;
 }
 for(let i=-31;i<14;i++){
   pebble(i%2?0x6fb957:0x449b68,i,.07,-5.39,.75,.49+rand()*.38,.57);
   const x=i+rand(),z=-3.7-rand()*.59;
   if(i%3===0)continue;
   for(let k=-1;k<=1;k++)pebble(0x3d9666,x+.105*k,.134,z,.055,.239,.051).rotation.z=-.58*k;
   for(let k=0;k<5;k++)pebble(i%2?0xfff4de:0xff9673,x+.095*Math.cos(k*1.257),.393+.095*Math.sin(k*1.257),z,.062,.075,.043);
   pebble(c.gold,x,.393,z+.043,.066,.067,.049);
 }
 bake(g,scene);
}
