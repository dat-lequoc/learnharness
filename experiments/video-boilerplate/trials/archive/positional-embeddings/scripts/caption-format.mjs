export function timestamp(seconds,separator='.') {
  if(!Number.isFinite(seconds)||seconds<0)throw new Error('Caption time must be nonnegative seconds.');
  const ms=Math.round(seconds*1000);
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+separator+String(ms%1000).padStart(3,'0');
}
export function formatCaptions(cues,format) {
  if(!['vtt','srt'].includes(format))throw new Error('Choose VTT or SRT.');
  if(!Array.isArray(cues))throw new Error('Captions must be an array of {start,end,text}.');
  const body=cues.map((cue,i)=>{
    if(!Number.isFinite(cue.start)||!Number.isFinite(cue.end)||cue.start<0||cue.end<=cue.start||typeof cue.text!=='string'||!cue.text.trim())throw new Error('Invalid caption cue '+i);
    const text=cue.text.replace(/\r\n/g,'\n').replace(/\n\s*\n/g,'\n');
    const escaped=format==='vtt'?text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'):text;
    return `${i+1}\n${timestamp(cue.start,format==='srt'?',':'.')} --> ${timestamp(cue.end,format==='srt'?',':'.')}\n${escaped}\n`;
  }).join('\n');
  return (format==='vtt'?'WEBVTT\n\n':'')+body;
}
