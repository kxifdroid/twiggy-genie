import type {PersonalAI} from "../../personal";
import { capture, upload } from "./record";
import { useEffect, useRef, useState } from "react";
import { speechError, transcript } from "./transcript";

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: { results: ArrayLike<{ 0: { transcript: string } }> }) => void;
  onend: () => void;
  onerror: (event: { error: string }) => void;
  start(): void;
  stop(): void;
  abort(): void;
}
type VoiceWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };

export function useVoice(draft: string, write: (s: string) => void, ai?:PersonalAI) {
  const browser = window as VoiceWindow;
  const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const [lang, language] = useState("en-IN");
  const [auto, automatic] = useState(false);
  const [listening, listen] = useState(false);
  const [speaking, speakingNow] = useState(false);
  const [notice, notify] = useState("");
  const [phase, setPhase] = useState("");
  const [seconds, elapsed] = useState(0);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceId, choose] = useState("");
  const cloud = useRef<AbortController | null>(null);
  const finish = useRef<(()=>void)|null>(null);
  const clock = useRef(0);
  const canRecord = !!(window.isSecureContext && navigator.mediaDevices && window.AudioContext && window.AudioWorkletNode);
  useEffect(()=>{
    if(!synth) return;
    const refresh=()=>setVoices(synth.getVoices().filter(v=>/^(hi|en)(-|$)/i.test(v.lang)));
    refresh();
    synth.addEventListener("voiceschanged",refresh);
    return ()=>synth.removeEventListener("voiceschanged",refresh);
  },[synth]);
  function timer(label:string, stop:()=>void) {
    clearTimeout(timeout.current);
    setPhase(label);
    elapsed(0);
    const began=Date.now();
    clock.current=window.setInterval(()=>elapsed(Math.min(15,Math.floor((Date.now()-began)/1000))),250);
    timeout.current=window.setTimeout(stop,15000);
  }
  function idle() {
    clearInterval(clock.current);
    clearTimeout(timeout.current);
    finish.current=null;
    setPhase("");
    listen(false);
  }
  const active = useRef<Recognition | null>(null);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const timeout = useRef<number>(0);
  const original = useRef("");
  function silence() {
    if (utterance.current) {
      utterance.current = null;
      synth?.cancel();
      speakingNow(false);
    }
  }
  function speak(text: string) {
    if (!synth || active.current || !text) return;
    silence();
    const u = new SpeechSynthesisUtterance(text.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "").replaceAll("₹"," rupees "));
    u.lang = /[\u0900-\u097f]/.test(text) || lang==="hi-IN" || lang==="mixed" ? "hi-IN" : "en-IN";
    u.voice = voices.find(v=>v.voiceURI===voiceId) ?? voices.find(v=>v.lang===u.lang) ?? null;
    if(u.voice) u.lang=u.voice.lang;
    u.onend = u.onerror = () => { if (utterance.current === u) { utterance.current = null; speakingNow(false); } };
    utterance.current = u;
    speakingNow(true);
    synth.speak(u);
  }
  function cancel() {
    if (cloud.current) {
      cloud.current.abort();
      cloud.current=null;
      idle();
      notify("");
      return;
    }
    const engine = active.current;
    if (!engine) return;
    active.current = null;
    clearTimeout(timeout.current);
    idle();
    engine.abort();
    write(original.current);
    notify("");
  }
  function fail(code:string) {
    console.warn("Dictation failed",/^[A-Za-z_-]{1,40}$/.test(code)?code:"unknown");
    notify(speechError(code));
  }
  function review(words:string) {
    if(!words.trim() || draft.length + (draft ? 1 : 0) + words.trim().length>1000) {
      write(draft);
      fail(words.trim()?"LONG":"no-speech");
      return;
    }
    write(transcript(draft,words));
    notify("Review quantities, restrictions and approvals before sending.");
  }
  async function record() {
    if(!canRecord || active.current || cloud.current) return;
    const token=sessionStorage.getItem("twiggy.token");
    if(!token) return fail("AUTH");
    if(!window.confirm("Record up to 15 seconds and send the clip via Twiggy to OpenAI for transcription? This uses AI credit. Stop sends the recording. Cancel before stopping to discard it.")) return;
    silence();
    const job=new AbortController();
    cloud.current=job;
    notify("");
    listen(true);
    setPhase("Waiting for microphone");
    const expire=()=>{cancel();fail("TIMEOUT");};
    timeout.current=window.setTimeout(expire,30000);
    try {
      const audio=await capture(job.signal,stop=>{
        finish.current=stop;
        timer("Recording",stop);
      });
      if(job.signal.aborted) return;
      clearInterval(clock.current);
      clearTimeout(timeout.current);
      finish.current=null;
      setPhase("Transcribing");
      timeout.current=window.setTimeout(expire,25000);
      const words=await upload(audio,lang,token,job.signal,ai);
      if(!job.signal.aborted) review(words);
    } catch(e) {
      if(job.signal.aborted) return;
      fail(e instanceof DOMException ? (e.name==="NotAllowedError"?"not-allowed":"audio-capture") :
        e instanceof TypeError?"TRANSCRIPTION_FAILED":e instanceof Error?e.message:"start");
    } finally {
      if(cloud.current===job) { cloud.current=null; idle(); }
    }
  }
  function start() {
    if (!Engine || lang==="auto") return record();
    if (active.current || cloud.current) return;
    silence();
    original.current = draft;
    let engine: Recognition;
    try { engine=new Engine(); } catch { fail("start"); return; }
    active.current = engine;
    let words = "";
    engine.lang = lang==="mixed"?"hi-IN":lang;
    engine.continuous = false;
    engine.interimResults = true;
    engine.onresult = event => {
      if (active.current !== engine) return;
      words = Array.from(event.results, r => r[0].transcript).join(" ").trim();
      write(transcript(draft, words));
    };
    engine.onend = () => {
      if (active.current !== engine) return;
      clearTimeout(timeout.current);
      active.current = null;
      idle();
      review(words);
    };
    engine.onerror = ({error}) => {
      if (active.current !== engine) return;
      cancel();
      fail(error);
    };
    notify("");
    listen(true);
    try {
      engine.start();
      timer("Listening",stop);
    } catch { engine.onerror({error:"start"}); }
  }
  function stop() {
    if(cloud.current) return finish.current?.();
    if(!active.current) return;
    clearTimeout(timeout.current);
    clearInterval(clock.current);
    setPhase("Processing");
    timeout.current=window.setTimeout(()=>{cancel();fail("TIMEOUT");},5000);
    try { active.current.stop(); } catch { cancel(); fail("aborted"); }
  }
  useEffect(() => () => { cancel(); silence(); }, []);
  return { start, cancel, stop, record, phase, seconds, canRecord, native: !!Engine, voices, voiceId, choose, silence, speak, lang, language, auto, automatic,
    notice, listening, speaking, available: !!Engine || canRecord, canSpeak: !!synth };
}
