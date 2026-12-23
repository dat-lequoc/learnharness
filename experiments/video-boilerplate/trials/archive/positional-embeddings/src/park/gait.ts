// Horizontal arc length is the common clock for the camera, bodies and paws.
const {PI,sin,cos}=Math;
export const pace=5.65, radius=1.52, half=PI*radius/2;
export const travel=(t:number)=>pace*(t-2.84);
export function path(s:number,straight=false){
 if(straight||s<=-half)return {x:s+half,z:-radius,a:0};
 if(s>=half)return {x:half-s,z:radius,a:PI};
 const a=s/radius+PI/2;
 return {x:radius*sin(a),z:-radius*cos(a),a};
}
export const duty=.274;
// Plant a paw at the world-space contact point throughout stance. In flight
// use a smooth return with matching tangents, so contact does not skate.
export function stepPoint(s:number,phase:number,stride:number,front:number,side:number,straight:boolean){
 const a=phase-Math.floor(phase),u=Math.max(0,(a-duty)/(1-duty));
 const lead=a<=duty?duty*.5-a:-duty*.5*cos(PI*u)-(1-duty)*sin(2*PI*u)/(2*PI);
 const p=path(s,straight),q=path(s+lead*stride,straight);
 const ax=front*.602,az=side*.276;
 const dx=q.x-p.x+ax*cos(q.a)-az*sin(q.a), dz=q.z-p.z+ax*sin(q.a)+az*cos(q.a);
 const h=sin(PI*u)**2;
 return {x:dx*cos(p.a)+dz*sin(p.a),z:dz*cos(p.a)-dx*sin(p.a),y:.104+h*(front>0?.38:.32),lift:h,roll:.72*h*sin(PI*2*u),yaw:p.a-q.a};
}
