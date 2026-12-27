// A deterministic provider fixture, not a model benchmark. It only sees the SDK
// request. Expected outcomes and the catalogue are deliberately unavailable here.
export const scripted: typeof fetch = async (_, init) => {
  const request = JSON.parse(String(init?.body));
  const prompt = JSON.parse(request.messages.at(-1).content);
  const text: string = prompt.user_request;
  let action: { name: string; args: object } | undefined;
  const candidate = prompt.context.options?.[0];
  if (!prompt.tools_already_run_this_turn.length) {
    const store = /\bfrom ([^,]+)/i.exec(text);
    action = { name: "search_restaurants", args: store ? { restaurant_name: store[1] } : { query: text } };
  } else if (candidate && /^(?:order|get me)|\bfor two\b/i.test(text)) {
    action = { name: "add_to_cart", args: { dish_id: candidate.dish_id, quantity: prompt.context.servings } };
  }
  const delta = action ? { tool_calls: [{ index: 0, id: "call_scripted", type: "function",
    function: { name: action.name, arguments: JSON.stringify(action.args) } }] }
    : { content: candidate ? candidate.name + " from " + candidate.restaurant + " costs ₹" + candidate.price +
      ". Would you like to add it?" : "Which dish would you like?" };
  const chunk = { id: "mock", model: request.model, created: 1, object: "chat.completion.chunk" };
  const frames = [
    { ...chunk, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: action ? "tool_calls" : "stop" }] },
    { ...chunk, choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } },
  ];
  return new Response(frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } });
};
