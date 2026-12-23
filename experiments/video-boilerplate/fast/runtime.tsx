import {createContext,useContext,useLayoutEffect,useRef,type CSSProperties} from 'react';
import {Audio,staticFile,useCurrentFrame,useVideoConfig} from 'remotion';
import * as THREE from 'three';

export type FilmProps={media:{fps:number;durationInFrames:number;duration:number;cues:Record<string,{start:number;end:number;speechEnd:number;text:string}>};preview:boolean;renderScale?:number};
export const RenderScale=createContext(1);
export function Narration(){return <Audio src={staticFile('narration.wav')}/>}
export type SceneFactory=(options:{renderer:THREE.WebGLRenderer;width:number;height:number})=>{scene:THREE.Scene;camera:THREE.Camera;update:(seconds:number)=>void;dispose?:()=>void};

/** Rendering lifecycle only. The author supplies every visible object, camera and light. */
export function FrameCanvas({create,width,height,preview=false,style}:{create:SceneFactory;width:number;height:number;preview?:boolean;style?:CSSProperties}){
  const canvas=useRef<HTMLCanvasElement>(null);
  const active=useRef<ReturnType<SceneFactory>&{renderer:THREE.WebGLRenderer}|null>(null);
  const frame=useCurrentFrame(),{fps}=useVideoConfig();
  const renderScale=useContext(RenderScale);
  useLayoutEffect(()=>{
    const renderer=new THREE.WebGLRenderer({canvas:canvas.current!,alpha:true,antialias:true,preserveDrawingBuffer:true});
    const resize=()=>{
      const displayed=canvas.current!.getBoundingClientRect().width;
      renderer.setPixelRatio(preview?Math.min(.6,Math.max(.15,displayed/width*window.devicePixelRatio)):renderScale);
      renderer.setSize(width,height,false);
      const view=active.current;if(view)renderer.render(view.scene,view.camera);
    };
    let resizeFrame=0;
    const scheduleResize=()=>{cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{resizeFrame=requestAnimationFrame(resize)})};
    const observer=new ResizeObserver(scheduleResize);
    for(let element=canvas.current!.parentElement;element;element=element.parentElement)observer.observe(element);
    resize();window.addEventListener('resize',scheduleResize);renderer.setClearColor(0,0);
    const world=create({renderer,width,height});active.current={...world,renderer};
    return ()=>{
      if(world.dispose)world.dispose();
      else {
        const resources=new Set<THREE.Material|THREE.BufferGeometry>();
        world.scene.traverse(node=>{if(node instanceof THREE.Mesh){resources.add(node.geometry);for(const material of Array.isArray(node.material)?node.material:[node.material])resources.add(material)}});
        resources.forEach(resource=>resource.dispose());
      }
      observer.disconnect();cancelAnimationFrame(resizeFrame);window.removeEventListener('resize',scheduleResize);renderer.dispose();active.current=null;
    };
  },[create,width,height,preview,renderScale]);
  useLayoutEffect(()=>{const view=active.current;if(view){view.update(frame/fps);view.renderer.render(view.scene,view.camera)}},[frame,fps,create,width,height,preview]);
  return <canvas ref={canvas} style={{width,height,...style}}/>;
}
