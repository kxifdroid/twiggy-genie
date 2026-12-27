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

export function useVoice(draft: string, write: (s: string) => void) {
  const browser = window as VoiceWindow;
  const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  const [lang, language] = useState("en-IN");
  const [auto, automatic] = useState(false);
  const [listening, listen] = useState(false);
  const [speaking, speakingNow] = useState(false);
  const [notice, notify] = useState("");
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
    u.lang = lang;
    u.onend = u.onerror = () => { if (utterance.current === u) { utterance.current = null; speakingNow(false); } };
    utterance.current = u;
    speakingNow(true);
    synth.speak(u);
  }
  function cancel() {
    const engine = active.current;
    if (!engine) return;
    active.current = null;
    clearTimeout(timeout.current);
    engine.abort();
    listen(false);
    write(original.current);
    notify("");
  }
  function start() {
    if (!Engine || active.current) return;
    silence();
    original.current = draft;
    const engine = new Engine();
    active.current = engine;
    let words = "";
    engine.lang = lang;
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
      listen(false);
      notify(words ? "Review the transcript before sending." : "No speech detected. Try again or type.");
    };
    engine.onerror = ({error}) => {
      if (active.current !== engine) return;
      cancel();
      notify(speechError(error));
    };
    notify("");
    listen(true);
    try {
      engine.start();
      timeout.current = window.setTimeout(() => { cancel(); notify("Listening timed out. Try again."); }, 30000);
    } catch { engine.onerror({error:"start"}); }
  }
  useEffect(() => () => { cancel(); silence(); }, []);
  return { start, cancel, stop: () => active.current?.stop(), silence, speak, lang, language, auto, automatic,
    notice, listening, speaking, available: !!Engine, canSpeak: !!synth };
}
