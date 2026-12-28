import { requestAI } from "./personal.ts";
import express from "express";
import { z } from "zod";
import type { Database } from "../db.ts";
import { CommerceError } from "../commerce/rules.ts";
import { metered, speechModel } from "./budget.ts";
import type { ModelOptions } from "./model.ts";

const maxBytes = 44 + 15 * 32000;

// Only accept our canonical 16 kHz, mono PCM16 layout. No container metadata,
// compressed payloads, extra chunks or client-reported durations are trusted.
export function validateRecording(b: Buffer) {
  if (!Buffer.isBuffer(b) || b.length < 8044 || b.length > maxBytes || b.length % 2 ||
      b.toString("latin1",0,4)!=="RIFF" || b.readUInt32LE(4)!==b.length-8 ||
      b.toString("latin1",8,16)!=="WAVEfmt " || b.readUInt32LE(16)!==16 ||
      b.readUInt16LE(20)!==1 || b.readUInt16LE(22)!==1 || b.readUInt32LE(24)!==16000 ||
      b.readUInt32LE(28)!==32000 || b.readUInt16LE(32)!==2 || b.readUInt16LE(34)!==16 ||
      b.toString("latin1",36,40)!=="data" || b.readUInt32LE(40)!==b.length-44)
    throw new CommerceError("INVALID_AUDIO",400);
  let peak = 0;
  for(let i=44;i<b.length;i+=2) peak = Math.max(peak,Math.abs(b.readInt16LE(i)));
  if(peak<32) throw new CommerceError("NO_SPEECH",422);
}

export function speechRouter(db: Database, options: ModelOptions = {}) {
  const router = express.Router();
  router.post("/", express.raw({type:"audio/wav",limit:maxBytes,inflate:false}), async(req,res)=>{
    if(req.get("X-Voice-Consent")!=="yes") throw new CommerceError("CONSENT_REQUIRED",400);
    const recordingId = z.uuid().parse(req.get("X-Recording-Id"));
    const language = z.enum(["auto","en-IN","hi-IN","mixed"]).parse(req.query.language ?? "auto");
    if (!req.is("audio/wav")) throw new CommerceError("INVALID_AUDIO",415);
    validateRecording(req.body);
    const ai = requestAI(req,options);
    const key = ai.apiKey ?? process.env.OPENAI_API_KEY;
    if (!key?.trim()) throw new CommerceError("OPENAI_KEY_MISSING",503);
    const form = new FormData();
    form.set("file",new Blob([new Uint8Array(req.body)],{type:"audio/wav"}),"order.wav");
    form.set("model",speechModel);
    if(language==="en-IN" || language==="hi-IN") form.set("language",language.slice(0,2));
    form.set("prompt","Indian food ordering in Hindi, Hinglish or English. Preserve negations, allergies, quantities and rupee amounts verbatim.");
    const usage = {input_tokens:0,output_tokens:0,estimated_usd:0,model_calls:0};
    const controller = new AbortController();
    res.on("close",()=>controller.abort());
    const result = await metered(db,null,usage,async()=>{
      try {
        const response = await (options.providerFetch ?? fetch)("https://api.openai.com/v1/audio/transcriptions",{
          method:"POST",body:form,headers:{Authorization:"Bearer "+key},
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]),redirect:"error",
        });
        if(!response.ok) {
          console.warn("Transcription rejected",response.status);
          throw new CommerceError(ai.personalModel && response.status===401 ? "INVALID_PERSONAL_KEY" :
            ai.personalModel && response.status===403 ? "PERSONAL_MODEL_ACCESS" :
            response.status===429?"PROVIDER_BUSY":"TRANSCRIPTION_FAILED",502,
            {provider_status:response.status});
        }
        const data = await response.json();
        const input = data.usage?.input_tokens, output = data.usage?.output_tokens;
        if(typeof data.text!=="string" || !Number.isSafeInteger(input) || input<0 ||
            !Number.isSafeInteger(output) || output<0) throw new Error("Invalid provider result");
        return {text:data.text.trim(),input,output};
      } catch(e) {
        if(e instanceof CommerceError) throw e;
        console.warn("Transcription interrupted",controller.signal.aborted?"cancelled":"provider");
        throw new CommerceError("TRANSCRIPTION_FAILED",502);
      }
    },res.locals.session,recordingId,ai.personalModel);
    if(!result.text) throw new CommerceError("NO_SPEECH",422);
    res.json({text:result.text,usage});
  });
  return router;
}
