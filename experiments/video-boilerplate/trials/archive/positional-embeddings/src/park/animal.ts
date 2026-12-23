import * as T from 'three';
import {Clay,connect,group,paint as c,V} from './solids';
import {makeHead} from './head';
import {path,stepPoint} from './gait';
const {PI,sin,cos}=Math;

function makeLeg(parent:T.Group,m:Clay,front:number,side:number,fur:number,cat:boolean){
 const leg=group(parent,`${side>0?'right':'left'} ${front>0?'foreleg':'hindleg'}`);
 const thigh=m.rod(leg,fur,front>0?.135:.173);
 const shin=m.rod(leg,fur,.116), sock=m.rod(leg,c.pearl,.094);
 const hip=m.ball(leg,fur,[0,0,0],front>0?[.189,.242,.155]:[.236,.28,.20]);
 const joint=m.ball(leg,fur,[0,0,0],[.148,.15,.144]);
 const hock=m.ball(leg,fur,[0,0,0],[.118,.119,.117]);
 const foot=group(leg,'paw');
 m.ball(foot,c.pearl,[.043,0,0],[.182,.104,.132]);
 for(const i of [-1,0,1])m.ball(foot,cat?c.cream:c.pearl,[.166-.014*Math.abs(i),-.029,i*.068],[.085,.068,.056],true);
 return (s:number,cycle:number,stride:number,y:number,tilt:number,straight:boolean)=>{
   const phase=cycle-(front>0?.406:0)-(side>0?.127:0);
   const p=stepPoint(s,phase,stride,front,side,straight);
   foot.position.set(p.x,p.y,p.z);foot.rotation.set(0,p.yaw,-p.roll,'YXZ');
   hip.position.set(.57*front,y+.57*front*tilt,side*.246);
   hock.position.set(p.x-(front>0?.047:.176)-.094*p.lift,p.y+.19-.055*p.lift,p.z);
   // Projected two-link IK. Fore elbows fold back; hind stifles fold forward.
   // A little stretch at full extension keeps the sock attached on tight curves.
   const delta=hock.position.clone().sub(hip.position),d=delta.length();
   const bend=Math.sqrt(Math.max(.006,(front>0?.493:.539)**2-.25*d*d));
   const normal=V(delta.y,-delta.x,0).normalize().multiplyScalar(front*bend);
   joint.position.lerpVectors(hip.position,hock.position,.5).add(normal);
   joint.position.z+=side*.038;
   connect(thigh,hip.position,joint.position);connect(shin,joint.position,hock.position);
   connect(sock,hock.position,foot.position);
 };
}
function makeTail(parent:T.Group,m:Clay,cat:boolean){
 const tail=group(parent,'tail chain'),count=cat?14:10;
 const links=Array.from({length:count},(_,k)=>{
   const r=cat?.093-.018*k/count:.135-.041*k/count;
   const color=k>=count-2?c.pearl:cat?(k%5<2?c.rusty:c.ginger):c.sky;
   return {bone:m.rod(tail,color,r),end:m.ball(tail,color,[0,0,0],[r,r,r],true)};
 });
 return (phase:number,alert:number)=>{
   const a=V(-.816,.045,0);
   for(let k=0;k<count;k++){
     const u=k/count, bend=cat?.2+.54*sin(phase+.5-3*u)+1.4*u**3+.22*alert:.65+.45*sin(phase+.3-1.4*u)+.88*u;
     const b=a.clone().addScaledVector(V(-cos(bend),sin(bend),.26*sin(phase+u*3)).normalize(),cat?.10:.104);
     links[k].end.position.copy(b);connect(links[k].bone,a,b);a.copy(b);
   }
 };
}
export function makeRunner(scene:T.Scene,m:Clay,cat:boolean){
 const root=group(scene,cat?'Clementine':'Indigo');const trunk=group(root,'spine');
 const fur=cat?c.ginger:c.sky;
 m.ball(trunk,fur,[0,0,0],[.985,.413,.403]);
 m.ball(trunk,fur,[.505,.013,0],[.514,.452,.413]);
 m.ball(trunk,fur,[-.555,.011,0],[.495,.425,.39]);
 m.ball(trunk,cat?c.cream:c.pearl,[.74,-.036,0],[.316,.406,.35]);
 for(const side of [-1,1]){
   if(cat){
     for(const i of [-1,0,1]){
       const stripe=m.ball(trunk,c.rusty,[i*.234-.017,.226,side*(i? .304:.326)],[.05,.171,.038]);
       stripe.rotation.x=-.62*side;stripe.rotation.z=.31;
     }
   }else{
     m.ball(trunk,c.blue,[-.186,.074,side*.37],[.204,.179,.041]).rotation.z=.51;
     m.ball(trunk,c.blue,[.077,-.029,side*.39],[.085,.075,.03]);
   }
 }
 const neck=group(trunk,'neck',[.76,.29,0]);neck.rotation.z=-.61;
 m.ball(neck,fur,[0,.035,0],[.384,.453,.355]);
 m.part(neck,new T.CylinderGeometry(.39,.407,.143,32),cat?0x148775:0xffb000,[0,.024,0]);
 for(const side of [-1,1]){
   m.ball(neck,c.gold,[0,.02,side*.407],[.092,.1,.04]);
   m.ball(neck,0xfff6cd,[0,.02,side*.439],[.052,.054,.018],true);
 }
 const head=makeHead(root,m,cat);const tail=makeTail(trunk,m,cat);
 const legs=[-1,1].flatMap(f=>[-1,1].map(s=>makeLeg(root,m,f,s,fur,cat)));
 const stride=cat?2.72:3.014;
 return (t:number,distance:number,offset:number,straight=false)=>{
   const p=path(distance,straight);const ph=distance/stride+(cat?.1:.63),ang=ph*PI*2;
   const alarm=cat?p.a/PI:1-p.a/PI;
   root.position.set(p.x+offset,0,p.z);root.rotation.y=-p.a;
   // The torso transfers weight from rear legs to front legs, then floats.
   const lift=1.014+.084*cos(ang+.27)+.046*cos(ang*2+1.13);
   const pitch=.163*sin(ang+.15)-.044;
   trunk.position.y=lift;trunk.rotation.set(-.2*sin(p.a),0,pitch);
   trunk.scale.x=1+.033*sin(2*ang-.5);
   for(const drive of legs)drive(distance,ph,stride,lift,pitch,straight);
   tail(ang,alarm);
   head.face.position.set(.93+.056*cos(ang),lift+.473+pitch*.57+.065*alarm,-.12*sin(p.a));
   const turn=cos(p.a);const yaw=PI*.5-(.68+.24*alarm)*turn+.065*sin(t*3.75);
   head.face.rotation.set(-.068-.057*sin(ang),yaw,-.075*turn*sin(ang+.47)+.17*sin(p.a),'YXZ');
   head.pose(t,ang,alarm,turn);
 };
}
