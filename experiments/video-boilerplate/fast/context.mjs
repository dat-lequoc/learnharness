/** Retain the current video request and its complete tool/review conversation. */
export function videoMessages(messages,request){
  const anchor=messages.findLastIndex(message=>message.role==='user'&&
    (typeof message.content==='string'?message.content.includes(request):message.content?.some(part=>part.type==='text'&&part.text.includes(request))));
  if(anchor<0)throw new Error('Cannot locate the video request; refusing to silently drop context.');
  return [...messages.slice(0,anchor).filter(message=>message.role==='system'),...messages.slice(anchor)];
}
