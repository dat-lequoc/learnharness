import * as T from 'three';
import {Clay,group,paint as c} from './solids';
const {sin,cos}=Math;
// The face looks down local +Z. The same detailed head rig supplies the close-up.
export function makeHead(parent:T.Group,clay:Clay,cat:boolean){
 const face=group(parent,cat?'Clementine / head':'Indigo / head');
 const fur=cat?c.ginger:c.sky, accent=cat?c.rusty:c.blue;
 const ball=clay.ball.bind(clay),curve=clay.curve.bind(clay);
 ball(face,fur,[0,0,0],[.638,.555,.548]);
 const ears:T.Group[]=[],eyes:T.Group[]=[],gaze:T.Group[]=[],brows:T.Mesh[]=[];
 for(const sign of [-1,1]){
   const ear=group(face,'ear',[sign*.38,.33,0]);ears.push(ear);
   if(cat){
     const leaf=group(ear,'pinna');leaf.scale.x=sign;
     clay.ear(leaf,fur,1,-.092);clay.ear(leaf,0xffa69c,.62,.009).position.y=.053;
     for(let k=0;k<2;k++){
      const spot=ball(face,accent,[sign*.569,-.01-k*.105,.213],[.041,.039,.132],true);spot.rotation.y=sign*.28;
     }
   }else{
     ball(ear,accent,[.213*sign,-.302,-.05],[.185,.452,.225]).rotation.z=sign*.32;
     ball(ear,accent,[.085*sign,-.06,0],[.17,.211,.197]);
     ball(ear,0x26377c,[.235*sign,-.416,.076],[.121,.219,.106]);
   }
   if(!cat&&sign===-1)ball(face,0x486bcb,[-.275,.085,.436],[.256,.31,.104]).rotation.y=-.45;
   const eye=group(face,'eye',[.253*sign,.058,.485]);eyes.push(eye);
   eye.rotation.y=sign*.39;
   ball(eye,c.pearl,[0,0,0],[.155,.20,.076]);
   const iris=group(eye,'iris');gaze.push(iris);
   ball(iris,cat?0x22614f:0x482941,[0,0,.064],[.109,.145,.046]);
   ball(iris,0x1b1932,[0,.004,.085],[.092,.13,.04]);
   ball(iris,0xffffff,[-.029,.067,.12],[.034,.039,.017],true);
   ball(iris,0xfffad3,[.049,-.034,.119],[.014,.014,.01],true);
   const brow=ball(face,c.ink,[.275*sign,.284,.42],[.098,.027,.03]);brows.push(brow);brow.rotation.y=sign*.45;
   ball(face,cat?c.cream:c.pearl,[sign*.12,-.164,cat?.504:.585],cat?[.17,.146,.135]:[.185,.158,.213]);
   if(cat){
     for(let k=0;k<2;k++){
       const y=-.116-k*.087;
       curve(face,0x663423,.011,[[sign*.259,y,.555],[sign*.47,y-.009,.516],[sign*.78,y+.04-k*.1,.473]]);
     }
   }
   curve(face,c.ink,.013,[[0,-.162,cat?.632:.762],[sign*.057,-.209,cat?.635:.782],[sign*.119,-.184,cat?.646:.8]]);
 }
 if(cat){
   for(const n of [-1,0,1]){
    const m=ball(face,accent,[n*.119,.424,.324],[.045,n===0?.17:.12,.041]);
    m.rotation.set(-.94,.1*n,-.12*n);
   }
 }else{
   ball(face,c.pearl,[0,.23,.449],[.086,.227,.088]).rotation.x=-.49;
   for(const k of [-1,0,1]) ball(face,c.sky,[k*.082,.52,.06],[.064,.125-.027*Math.abs(k),.09]).rotation.z=-.49;
 }
 const nose=ball(face,c.ink,[0,-.082,cat?.631:.782],cat?[.085,.057,.062]:[.146,.1,.108]);nose.material=clay.surface(c.ink);
 ball(face,0x877d96,[-.025,-.055,cat?.685:.88],[.028,.012,.012],true);
 const jaw=group(face,'jaw',[0,-.269,cat?.523:.642]);
 ball(jaw,c.ink,[0,0,0],[.103,.115,.056]);
 const tongue=ball(jaw,0xf75976,[0,-.072,.018],[.069,.13,.052]);
 return {face,pose(t:number,phase:number,alert:number,look:number){
   const blink=Math.max(0,1-Math.abs(((t+(cat?.62:1.75))%2.83)-1.47)/.092);
   for(let i=0;i<2;i++){
    const s=i===0?-1:1;
    eyes[i].scale.y=(.91+alert*.16)*(1-.947*blink);
    gaze[i].position.set(.036*look,.012*sin(3*t),0);
    brows[i].position.y=.276+.049*alert+.013*sin(phase+.8*i);
    brows[i].position.z=.423-.049*alert;brows[i].rotation.z=s*(.32-.72*alert);
    ears[i].rotation.set(cat?-.15+.095*sin(phase+i):-.16-.39*sin(phase+.3*i),s*.12,
       cat?s*(-.06-.22*alert+.065*sin(phase+i)):s*(.21+.29*cos(phase+.42*i)));
   }
   jaw.scale.set(1-.36*alert,cat?.07+.8*alert:.94,.98);
   tongue.visible=!cat;tongue.rotation.x=.17+.23*cos(phase);tongue.rotation.z=.15*sin(phase*2);
 }};
}
