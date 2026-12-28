export const chatModels = ["gpt-5.4-nano","gpt-5-mini","gpt-5.4-mini","gpt-5.2","gpt-5.4"] as const;
export type ChatModel = typeof chatModels[number];
export type PersonalAI = { key:string; model:ChatModel };
export const validKey = (key:string) => /^sk-[A-Za-z0-9_-]{20,500}$/.test(key) && !key.startsWith("sk-admin-");
export function personalHeaders(ai?:PersonalAI):Record<string,string> {
  if(!ai) return {};
  if(!globalThis.isSecureContext) throw new Error("Use HTTPS or localhost to connect your OpenAI key.");
  return {"X-Twiggy-OpenAI-Key":ai.key, "X-Twiggy-Chat-Model":ai.model};
}
