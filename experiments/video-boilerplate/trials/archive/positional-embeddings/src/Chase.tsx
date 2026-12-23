import {useLayoutEffect,useRef} from 'react';
import {useCurrentFrame,useVideoConfig} from 'remotion';
import {Shot,createView,sizes} from './park/view';
import {at,step,during,col} from './art';

// Each shot is a WebGL2 viewport. No animation loop: atomically set the whole pose
// and draw in the same React layout pass as the matching Remotion frame.
function Viewport({shot,x,y,opacity=1}:{shot:Shot;x:number;y:number;opacity?:number}){
 const ref=useRef<HTMLCanvasElement>(null);
 const view=useRef<ReturnType<typeof createView>|null>(null);
 const t=useCurrentFrame()/useVideoConfig().fps;
 const [width,height]=sizes[shot];
 useLayoutEffect(()=>{
  const context=createView(ref.current!,shot);view.current=context;
  return ()=>{context.dispose();view.current=null};
 },[shot]);
 useLayoutEffect(()=>{view.current?.draw(t)},[t,shot]);
 return <canvas ref={ref} width={width} height={height} style={{width,height,left:x,top:y,opacity,position:'absolute'}}/>;
}
export function Chase({t}:{t:number}){
 const exit=step(t,at(3,-.60),.91);
 const peek=during(t,at(3,2.01),at(7,-.45),.64)*(1-during(t,at(5,-.48),at(5,1.48),.46));
 const base=440-step(t,at(4,.38),.71)*60-step(t,at(7,-.24),1.26)*65;
 return <>
  {exit<1&&<Viewport shot="park" x={0} y={360+725*exit} opacity={1-exit}/>}
  {peek>0&&<Viewport shot="peek" x={col(t<at(5)?3:1)-108} y={base-201+114*(1-peek)} opacity={peek}/>}
  {t>=46.37&&t<48.95&&<Viewport shot="run" x={0} y={0}/>}
 </>;
}
