// Text only. Nothing in a recognition result can trigger the send or checkout actions.
export function transcript(draft: string, words: string) {
  return [draft, words.trim()].filter(Boolean).join(" ").slice(0,1000);
}

export function speechError(code: string) {
  const messages: Record<string,string> = {
    "not-allowed":"Microphone access denied. Allow this site in browser and device settings.",
    "service-not-allowed":"Browser speech service blocked. Try cloud dictation.",
    network:"Browser speech service unreachable. Try cloud dictation or type.",
    "audio-capture":"Check your microphone connection and close other recording apps.",
    "language-not-supported":"Try another language or use cloud dictation.",
    "no-speech":"No speech detected. Try again.",
    aborted:"Dictation interrupted. Try again.",
    INVALID_PERSONAL_KEY:"Check your OpenAI key in API key settings.",
    PERSONAL_MODEL_ACCESS:"Check transcription permissions for your OpenAI project.",
    AUTH:"Sign in or try as guest before using cloud dictation.",
    NO_SPEECH:"No speech detected. Speak closer to the microphone.",
    TRANSCRIPTION_FAILED:"Transcription failed. Check your connection or try typing.",
    INVALID_AUDIO:"Recording could not be read. Record a new clip.",
    PROVIDER_BUSY:"Transcription temporarily unavailable. Try again later.",
    RATE_LIMITED:"Too many clips. Wait a minute before trying again.",
    OPENAI_KEY_MISSING:"Cloud dictation is not configured. Use browser speech or type.",
    DUPLICATE_RECORDING:"This recording was already submitted. Record a new clip.",
    PERSONAL_BUDGET_REACHED:"Account or session voice allowance reached. Use browser speech or type.",
    GENIE_BUDGET_REACHED:"Shared AI allowance reached. Use browser speech or type.",
    LONG:"Transcript exceeds 1,000 characters. Try a shorter request.",
    TIMEOUT:"Dictation timed out. Check your connection or try again.",
  };
  return messages[code] ?? "Could not start speech recognition. Try another browser or type.";
}
