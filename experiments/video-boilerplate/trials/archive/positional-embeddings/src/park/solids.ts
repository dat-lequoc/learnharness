import * as T from 'three';
export type P = [number,number,number];
export const V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
export const paint={ink:0x251e37, pearl:0xfff8e9,cream:0xffe5b2, sky:0x7caaff, blue:0x3654ac, ginger:0xff8524, rusty:0xb84713, rose:0xff8193, gold:0xffbe27};
export function group(parent:T.Object3D,name:string,xyz:P=[0,0,0]){
  const g=new T.Group();g.name=name;g.position.set(...xyz);parent.add(g);return g;
}
export const UP=V(0,1,0);
// Geometry and surface caches belong to a single WebGL view, not the composition.
export class Clay {
  private orb=new T.SphereGeometry(1,24,16);
  private bead=new T.SphereGeometry(1,12,9);
  private boxGeo=new T.BoxGeometry(1,1,1);
  private shaft=new T.CylinderGeometry(1,1,1,14);
  private surfaces=new Map<number,T.MeshPhongMaterial>();
  surface(color:number){
    if(!this.surfaces.has(color))this.surfaces.set(color,new T.MeshPhongMaterial({color,shininess:20,specular:0x16141c}));
    return this.surfaces.get(color)!;
  }
  part(parent:T.Object3D,geo:T.BufferGeometry,color:number,at:P,size:P=[1,1,1]){
    const m=new T.Mesh(geo,this.surface(color)); m.position.set(...at);m.scale.set(...size);
    m.castShadow=true; parent.add(m);return m;
  }
  ball(parent:T.Object3D,color:number,at:P,size:P,small=false){return this.part(parent,small?this.bead:this.orb,color,at,size)}
  box(parent:T.Object3D,color:number,at:P,size:P){return this.part(parent,this.boxGeo,color,at,size)}
  rod(parent:T.Object3D,color:number,r:number){return this.part(parent,this.shaft,color,[0,0,0],[r,1,r])}
  curve(parent:T.Object3D,color:number,r:number,points:P[]){
    const spline=new T.CatmullRomCurve3(points.map(q=>V(...q)));
    return this.part(parent,new T.TubeGeometry(spline,12,r,7,false),color,[0,0,0]);
  }
  // Rounded triangular pinnae, extruded and bevelled, with a smaller inset.
  ear(parent:T.Object3D,color:number,size:number,z:number){
    const s=new T.Shape();s.moveTo(-.215,-.02);s.quadraticCurveTo(-.22,.02,.051,.328);
    s.quadraticCurveTo(.139,.442,.176,.318);s.quadraticCurveTo(.233,.123,.20,-.065);s.closePath();
    return this.part(parent,new T.ExtrudeGeometry(s,{curveSegments:8,depth:.056,bevelSegments:4,bevelThickness:.046,bevelSize:.038}),color,[0,0,z],[size,size,size]);
  }
}
export function connect(m:T.Mesh,a:T.Vector3,b:T.Vector3,overlap=0){
  const dir=b.clone().sub(a);m.position.lerpVectors(a,b,.5);m.scale.y=dir.length()+overlap;
  m.quaternion.setFromUnitVectors(UP,dir.normalize());
}
