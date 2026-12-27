import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { CommerceError } from "../commerce/rules.ts";
import * as s from "../mcp/schemas.ts";

const outputs = {
  search_restaurants: s.results, get_menu: s.dishes, view_cart: s.cart,
  add_to_cart: s.cart, update_cart_item: s.cart, remove_from_cart: s.cart,
  preview_order: s.preview, place_order: s.placed, track_order: s.order, cancel_order: s.order,
};
export type ToolName = keyof typeof outputs;
export type Trace = { tool: ToolName; input: Record<string, unknown>; status: "ok" | "error"; summary: string; latency_ms: number };
export type Emit = (event: string, data: unknown) => void;

const errorSchema = z.object({ error: z.object({
  code: z.string(), message: z.string(), details: z.record(z.string(), z.unknown()).optional(),
}) });
export class ToolFailure extends Error {
  constructor(readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

function describe(data: z.infer<(typeof outputs)[ToolName]>) {
  const retry = "fallback_query" in data && data.fallback_query ? " · Retried with “" + data.fallback_query + "” using the same filters" : "";
  if ("restaurants" in data) return data.restaurants.length + " matching restaurants" + retry;
  if ("dishes" in data) return data.dishes.length + " eligible menu items" + retry;
  if ("status" in data) return "Order " + data.status.toLowerCase().replaceAll("_", " ");
  if ("confirmation_id" in data) return "Preview ready for ₹" + data.total;
  return "Cart total ₹" + data.total;
}

export class GenieMcp {
  private client = new Client({ name: "twiggy-genie", version: "1.0.0" });
  private connected = false;
  readonly trace: Trace[] = [];
  constructor(private url: URL, private authorization: string, private emit: Emit, private signal: AbortSignal) {}

  async call<K extends ToolName>(name: K, args: Record<string, unknown> = {}): Promise<z.infer<(typeof outputs)[K]>> {
    this.signal.throwIfAborted();
    if (!this.connected) {
      await this.client.connect(new StreamableHTTPClientTransport(this.url, {
        requestInit: { headers: { Authorization: this.authorization }, redirect: "error" },
      }), { signal: this.signal }).catch(() => {
        throw new CommerceError("MCP_CONNECTION_FAILED", 502, { tool: name });
      });
      this.connected = true;
    }
    const started = Date.now();
    // Only expose public tool fields. Never include approval IDs, cancellation notes or headers.
    const visible = ["query", "restaurant_id", "restaurant_name", "city", "cuisine", "constraints", "meal", "replacing_dish_id",
      "min_rating", "max_price", "limit", "quantity", "dish_id", "replacement_dish_id",
      "expected_cart_version", "order_id", "accept_budget_override", "personalize", "repeat_order_id"];
    const input = Object.fromEntries(Object.entries(args).filter(([key]) => visible.includes(key)));
    this.emit("tool_start", { tool: name, input });
    const finish = (status: Trace["status"], summary: string) => {
      const event = { tool: name, input, status, summary, latency_ms: Date.now() - started };
      this.trace.push(event);
      this.emit("tool_result", event);
    };
    const result = await this.client.callTool({ name, arguments: args }, undefined, { signal: this.signal })
      .catch(() => {
        finish("error", "MCP request failed. Check your cart before retrying.");
        throw new CommerceError("MCP_REQUEST_FAILED", 502, { tool: name });
      });
    if (result.isError) {
      const parsed = errorSchema.safeParse(result.structuredContent);
      const e = parsed.success ? parsed.data.error : { code: "INVALID_INPUT", message: "Invalid tool arguments.", details: undefined };
      finish("error", e.message);
      throw new ToolFailure(e.code, e.message, e.details);
    }
    const envelope = z.object({ success: z.literal(true), data: z.unknown() }).safeParse(result.structuredContent);
    if (!envelope.success) throw new CommerceError("INVALID_MCP_RESPONSE", 502);
    const parsed = outputs[name].safeParse(envelope.data.data);
    if (!parsed.success) throw new CommerceError("INVALID_MCP_RESPONSE", 502);
    finish("ok", describe(parsed.data));
    return parsed.data as z.infer<(typeof outputs)[K]>;
  }

  close() { return this.client.close(); }
}
