import * as T from 'three';
import {Clay,group} from './solids';
import {park} from './landscape';
import {makeHead} from './head';
import {makeRunner} from './animal';
import {travel,path} from './gait';
export type Shot='park'|'peek'|'run';
export const sizes:Record<Shot,[number,number]>={park:[1920,720],peek:[216,160],run:[1920,218]};
function rig(scene:T.Scene,shadows:boolean){
 const sky=new T.HemisphereLight(0xfff8fa,0xffd1bd,1.53);
 const key=new T.DirectionalLight(0xfff1d1,2.03);
 const rim=new T.DirectionalLight(0xcdeeff,1.65);rim.position.set(1,3,-4);
 scene.add(sky,key,key.target,rim);
 if(shadows){
   key.castShadow=true;
   Object.assign(key.shadow.camera,{left:-6.8,right:6.8,top:4.5,bottom:-4.5,near:.1,far:28});
   key.shadow.camera.updateProjectionMatrix();key.shadow.mapSize.set(1024,768);key.shadow.bias=-.0006;key.shadow.normalBias=.013;key.shadow.radius=3;
 }
 return (x:number,z:number)=>{key.position.set(x-4,8,z+4);key.target.position.set(x,0,z)};
}
function fill(stage:T.Scene,shot:Shot){
 const m=new Clay(),sun=rig(stage,shot==='park');sun(0,0);
 const [w,h]=sizes[shot];
 if(shot==='peek'){
   const camera=new T.OrthographicCamera(-1.25,1.25,.926,-.926,.1,7);
   camera.position.set(0,.127,4);
   const cat=makeHead(group(stage,'Portrait'),m,true);
   return {camera,tick(t:number){
     cat.face.rotation.set(.048+.085*Math.cos(3*t),.29*Math.sin(1.81*t),.11*Math.sin(2.22*t));
     cat.pose(t,5*t,.03,.8*Math.cos(t*2.72));
   }};
 }
 const cat=makeRunner(stage,m,true),dog=makeRunner(stage,m,false);
 if(shot==='run'){
   const camera=new T.OrthographicCamera(-13.65,13.65,1.55,-1.55,.1,30);
   // Side-tracking insert: same skeletons and world speed, dolly counter to the run.
   return {camera,tick(t:number){
     const d=travel(t-44.83),x=path(d,true).x,screenX=-18.9+(t-46.38)*15.08;
     cat(t,d,-2.68,true);dog(t,d,2.68,true);
     camera.position.set(x-screenX,2.24,11);camera.lookAt(x-screenX,1.29,-1.52);
     sun(x,-1.52);
   }};
 }
 park(stage,m);
 const camera=new T.PerspectiveCamera(21.2,w/h,.16,48);
 return {camera,tick(t:number){
   const d=travel(t),p=path(d),push=T.MathUtils.smoothstep(t,5.28,7.13);
   // The pair run the same hairpin on laterally translated paths. Neither changes identity.
   cat(t,d,-2.25);dog(t,d,2.25);
   const cx=p.x+.32*Math.cos(p.a)-.13*push;
   camera.position.set(cx+.42*Math.sin(t*.73),2.24+.29*Math.sin(t*.61),p.z+12.85-1.62*push);
   camera.lookAt(cx,1.04+.04*Math.cos(.84*t),p.z);
   sun(p.x,p.z);
 }};
}
export function createView(canvas:HTMLCanvasElement,shot:Shot){
 const [width,height]=sizes[shot];
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:true});
 renderer.setSize(width,height,false);renderer.setClearColor(0,0);
 renderer.shadowMap.enabled=shot==='park';renderer.shadowMap.type=T.PCFShadowMap;
 const scene=new T.Scene(),{camera,tick}=fill(scene,shot);
 return {draw(t:number){tick(t);renderer.render(scene,camera)},dispose(){
   const all=new Set<T.Material|T.BufferGeometry>();
   scene.traverse(node=>{
     if(node instanceof T.Mesh){all.add(node.geometry);all.add(node.material)}
     if(node instanceof T.DirectionalLight)node.shadow.dispose();
   });all.forEach(r=>r.dispose());renderer.dispose();
 }};
}
