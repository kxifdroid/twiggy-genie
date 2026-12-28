import {personalHeaders, type PersonalAI} from "../../personal";
export type Prefs = {
  city: string;
  diet: string;
  allergens: string[];
  budget: number | null;
  address?: { address_text: string; lat: number; lng: number; label: string };
};
export type Profile = Prefs & { name: string; email: string | null; user_id: string };
export type Item = { dish_id: string; name: string; quantity: number; unit_price: number };
export type Cart = {
  cart_id: string | null;
  version: number;
  restaurant_name: string | null;
  total: number;
  items: Item[];
  eta_minutes: number;
  warnings: string[];
  constraints: { max_total?: number };
};
export type Preview = Cart & {
  delivery_address: { address_text: string };
  expires_at: string;
  high_value_required: boolean;
  budget_override_required: boolean;
};
export type Dish = {
  preference?: string;
  dish_id: string;
  name: string;
  price: number;
  restaurant: string;
  rating: number;
  eta_minutes: number;
  veg_type: string;
  allergens: string[];
};
export type Order = {
  order_id: string;
  status: string;
  total: number;
  restaurant_name?: string;
  remaining_eta_minutes?: number;
  eta_minutes?: number;
  can_cancel?: boolean;
  items?: Item[];
};
export type Past = {
  id: string;
  createdAt: string;
  status: string;
  restaurant: { name: string };
  total: number;
  items: { dishName: string; quantity: number }[];
};
export type Trace = { tool: string; input?: Record<string, unknown>; summary?: string; status?: string; latency_ms?: number };
export type Selection = { result_id:string; dish_id:string };
export type Answer = {
  result_id?: string;
  prompt?: string;
  swap?: boolean;
  hinglish?: boolean;
  conversation_id: string;
  reply: string;
  cart?: Cart;
  preview?: Preview;
  trace: Trace[];
  options?: Dish[];
  alternativeNotice?: string;
  order?: Order;
  awaiting_confirmation?: "checkout" | "cancel" | "budget" | null;
};
export type Turn = Partial<Answer> & {
  message: string;
  reply: string;
  trace: Trace[];
  running?: string;
  error?: string;
  numbered?: boolean;
  servings?: number;
};
export const initial: Prefs = { city: "Bengaluru", diet: "veg", allergens: [], budget: 500 };
export const diets: Record<string, string> = {
  veg: "Vegetarian",
  nonveg: "Non-vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
};
export const empty: Cart = {
  cart_id: null,
  version: 0,
  total: 0,
  items: [],
  restaurant_name: null,
  eta_minutes: 0,
  warnings: [],
  constraints: {},
};
export const money = (n: number) => "₹" + n.toLocaleString("en-IN");
const errors: Record<string, string> = {
  PERSONAL_BUDGET_REACHED: "Your AI allowance is used up. Cart and checkout still work.",
  INVALID_CREDENTIALS: "Check your email and password.",
  ACCOUNT_CONFLICT: "An account with that email already exists.",
  UNAUTHENTICATED: "Your session expired. Please sign in again.",
  GENIE_BUDGET_REACHED: "Genie’s AI allowance is used up. Cart and checkout still work.",
  KEY_IN_CHAT:"Use the API key button instead of pasting keys into chat.",
  INVALID_PERSONAL_KEY:"Check your key in API key settings. OpenAI could not use it.",
  INVALID_CHAT_MODEL:"Choose a supported chat model in API key settings.",
  PERSONAL_MODEL_ACCESS:"Check project permissions or choose a different model in API key settings.",
  PERSONAL_QUOTA:"Your OpenAI project reached its quota or rate limit.",
  OPENAI_KEY_MISSING: "The server needs an OpenAI key for recommendations.",
  OPENAI_REQUEST_FAILED: "Genie couldn’t reach the model. Please try again.",
  CART_CHANGED: "Your cart changed. Please review it again.",
  BUDGET_EXCEEDED: "That quantity exceeds your order budget.",
  ORDER_NOT_CANCELLABLE: "This order can no longer be cancelled.",
  RATE_LIMITED: "Please wait a minute and try again.",
  CHAT_BUSY: "A reply is still in progress.",
  CHAT_TIMEOUT: "This took too long. Check your cart before trying again.",
  INVALID_INPUT: "Check the entered values.",
  INTERNAL_ERROR: "The server couldn’t complete your request. Please try again.",
};
export function problem(code: string) {
  return new Error(
    errors[code] ??
      (code ? code.toLowerCase().replaceAll("_", " ") : "Could not reach Twiggy. Check the server."),
  );
}
async function request(path: string, method: string, body?: unknown, signal?: AbortSignal, ai?:PersonalAI) {
  const token = sessionStorage.getItem("twiggy.token");
  const res = await fetch("/api" + path, {
    method,
    signal: signal ?? AbortSignal.timeout(90000),
    redirect: "error",
    headers: {
      ...(path==="/chat" && personalHeaders(ai)),
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...(token && { Authorization: "Bearer " + token }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    if (err.error === "UNAUTHENTICATED") window.dispatchEvent(new Event("twiggy:expired"));
    throw problem(err.error);
  }
  return res;
}
export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await request(path, method, body);
  return res.status === 204 ? (undefined as T) : res.json();
}

// POST chat and authenticated GET tracking both use SSE. Frames can span multiple UTF-8 chunks.
export async function stream(
  path: string,
  body: unknown,
  signal: AbortSignal,
  onEvent: (name: string, value: unknown) => void,
  ai?:PersonalAI,
) {
  const res = await request(path, body ? "POST" : "GET", body, signal, ai);
  if (!res.body) throw new Error("No response stream");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + value).replaceAll("\r\n", "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const lines = buffer.slice(0, end).split("\n");
        buffer = buffer.slice(end + 2);
        const event = lines
          .find((l) => l.startsWith("event:"))
          ?.slice(6)
          .trim();
        const data = lines
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5))
          .join("\n");
        if (!event || !data) continue;
        const parsed = JSON.parse(data);
        if (event === "error") throw problem(parsed.error);
        onEvent(event, parsed);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
