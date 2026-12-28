import {personalHeaders, type PersonalAI} from "../../personal";
// Use Web Audio to produce one wire format across browser-specific recorder codecs.
export function wav(samples: Float32Array, rate: number) {
  const count = Math.min(240000,Math.floor(samples.length*16000/rate));
  const buffer = new ArrayBuffer(44+count*2);
  const view = new DataView(buffer);
  function label(offset:number, name:string) {
    for(let i=0;i<name.length;i++) view.setUint8(offset+i,name.charCodeAt(i));
  }
  label(0,"RIFF"); label(8,"WAVEfmt "); label(36,"data");
  for(const [offset,value] of [[4,buffer.byteLength-8],[16,16],[24,16000],[28,32000],[40,count*2]])
    view.setUint32(offset,value,true);
  for(const [offset,value] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(offset,value,true);
  for(let i=0;i<count;i++){
    const start=Math.floor(i*rate/16000), end=Math.max(start+1,Math.floor((i+1)*rate/16000));
    let sum=0;
    for(let j=start;j<end;j++) sum+=samples[j];
    view.setInt16(44+i*2,32767*Math.min(1,Math.max(-1,sum/(end-start))),true);
  }
  return buffer;
}

export async function capture(signal:AbortSignal, ready:(stop:()=>void)=>void) {
  const context = new AudioContext();
  let stream:MediaStream|undefined;
  const close = () => {
    stream?.getTracks().forEach(track=>track.stop());
    if(context.state!=="closed") void context.close().catch(()=>{});
  };
  signal.addEventListener("abort",close,{once:true});
  try {
    await context.resume();
    signal.throwIfAborted();
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    signal.throwIfAborted();
    await context.audioWorklet.addModule("/pcm.js");
    signal.throwIfAborted();
    const source=context.createMediaStreamSource(stream);
    const node=new AudioWorkletNode(context,"pcm",{channelCount:1,channelCountMode:"explicit"});
    const samples=new Float32Array(context.sampleRate*15);
    let used=0;
    await new Promise<void>((resolve,reject)=>{
      signal.addEventListener("abort",()=>reject(signal.reason),{once:true});
      stream!.getAudioTracks()[0].onended=()=>reject(new Error("audio-capture"));
      node.onprocessorerror=()=>reject(new Error("audio-capture"));
      node.port.onmessage=({data}:{data:Float32Array})=>{
        const block=data.subarray(0,samples.length-used);
        samples.set(block,used);
        used+=block.length;
        if(used===samples.length) resolve();
      };
      source.connect(node).connect(context.destination);
      ready(resolve);
    });
    signal.throwIfAborted();
    if(used<context.sampleRate/4) throw new Error("no-speech");
    return wav(samples.subarray(0,used),context.sampleRate);
  } finally {
    signal.removeEventListener("abort",close);
    close();
  }
}

export async function upload(audio:ArrayBuffer, language:string, token:string, signal:AbortSignal, ai?:PersonalAI) {
  signal.throwIfAborted();
  const response=await fetch("/api/transcribe?language="+encodeURIComponent(language),{
    method:"POST",redirect:"error",signal,body:audio,headers:{...personalHeaders(ai),"Content-Type":"audio/wav",Authorization:"Bearer "+token,
      "X-Voice-Consent":"yes","X-Recording-Id":crypto.randomUUID()},
  });
  if(response.status===401) throw new Error("AUTH");
  const data=await response.json();
  if(!response.ok) throw new Error(data.error);
  return data.text as string;
}
