import type { Request } from "express";
import { chatModels, validKey, type ChatModel } from "../../../personal.ts";
import { CommerceError } from "../commerce/rules.ts";
import type { ModelOptions } from "./model.ts";

// Never mutate a shared client or process.env. Only chat and transcription use these headers.
export function requestAI(req:Request, defaults:ModelOptions):ModelOptions {
  const key=req.get("X-Twiggy-OpenAI-Key");
  const model=req.get("X-Twiggy-Chat-Model");
  if(key===undefined && model===undefined) return defaults;
  if(!key || !validKey(key)) throw new CommerceError("INVALID_PERSONAL_KEY",400);
  if(!chatModels.includes(model as ChatModel)) throw new CommerceError("INVALID_CHAT_MODEL",400);
  return {...defaults,apiKey:key,personalModel:model as ChatModel};
}
