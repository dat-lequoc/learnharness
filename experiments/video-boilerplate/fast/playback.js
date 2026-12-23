// Load the authored scene only while the encoded film is unavailable.
const container=document.getElementById('player');
const caption=document.getElementById('caption');
function preview(){
  const script=document.createElement('script');script.src='./bundle.js';document.body.append(script);
}
async function start(){
  let status;
  try{status=await (await fetch('./status.json',{cache:'no-store'})).json()}catch{return preview()}
  const video=document.createElement('video');
  if(new URL(location.href).searchParams.has('preview')||!status.video||!video.canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"'))return preview();
  video.controls=true;video.playsInline=true;video.preload='metadata';video.style.width='100%';video.src=status.video;
  const track=document.createElement('track');track.kind='captions';track.label='English';track.srclang='en';track.src='./assets/captions.vtt';video.append(track);
  track.track.mode='hidden';
  track.track.addEventListener('cuechange',()=>{caption.textContent=Array.from(track.track.activeCues??[]).map(cue=>cue.text).join(' ')});
  video.addEventListener('error',()=>{video.pause();container.replaceChildren();preview()},{once:true});
  container.append(video);document.getElementById('status').textContent='Ready';
  const download=document.getElementById('download');download.href=status.video;download.hidden=false;
  window.__fastPlayback='encoded-video';
}
start();
