// Text only. Nothing in a recognition result can trigger the send or checkout actions.
export function transcript(draft: string, words: string) {
  return [draft, words.trim()].filter(Boolean).join(" ").slice(0,1000);
}

export function speechError(code: string) {
  if (code === "not-allowed" || code === "service-not-allowed")
    return "Microphone access denied. Type or change site permissions.";
  return code === "no-speech" ? "No speech detected. Try again." : "Voice unavailable. You can still type.";
}
