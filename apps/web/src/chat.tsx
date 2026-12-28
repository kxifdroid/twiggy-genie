import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  LoaderCircle,
  History,
  Sparkles,
  Plus,
  Star,
  TriangleAlert,
} from "lucide-react";
import Markdown from "react-markdown";
import { Volume2 } from "lucide-react";
import { mealAt } from "../../meal";
import { Genie } from "./art";
import { money, type Turn, type Cart, type Order, type Selection } from "./api";

const ideas = [
  ["Spicy biryani", "Find me a spicy biryani"],
  ["Crispy dosa", "Show me some dosa options"],
  ["Something sweet", "Find me a dessert under ₹300"],
];
export function Welcome({ choose, signedIn }: { choose: (s: string) => void; signedIn: boolean }) {
  return (
    <div className="welcome">
      <Genie />
      <h1>
        What are you <em>craving?</em>
      </h1>
      <p>Ask in English or Hinglish. I’ll find food that fits your preferences.</p>
      <button className="mealPick" onClick={() => choose("Suggest something for " + mealAt())}>
        <Sparkles size={15}/> Suggestions for {mealAt()}
      </button>
      <div className="ideas">
        {ideas.map(([title, message], i) => (
          <button key={title} onClick={() => choose(message)}>
            <div style={{ backgroundPosition: ["center top", "center", "center bottom"][i] }} />
            <span>
              {title}
              <ArrowUpRight size={17} />
            </span>
          </button>
        ))}
      </div>
      {signedIn && (
        <div className="shortcuts">
          <button onClick={() => choose("Recommend something for me")}><Sparkles size={15}/> Picks for me</button>
          <button onClick={() => choose("Order my usual")}><History size={15}/> Order my usual</button>
        </div>
      )}
    </div>
  );
}
const labels: Record<string, string> = {
  search_restaurants: "Search restaurants",
  get_menu: "Check menu",
  view_cart: "Check cart",
  add_to_cart: "Add to cart",
  update_cart_item: "Edit cart",
  remove_from_cart: "Remove item",
  preview_order: "Review order",
  place_order: "Place order",
  track_order: "Check delivery",
  cancel_order: "Cancel order",
};
const label = (name: string) => labels[name] || name.replaceAll("_", " ");
export function Exchange({
  turn: t,
  active,
  blocked,
  loading,
  read,
  cart,
  send,
  live,
  track,
}: {
  turn: Turn;
  active: boolean;
  blocked: boolean;
  loading: boolean;
  read?: (s: string) => void;
  cart: Cart;
  send: (s: string, selection?:Selection) => void;
  live?: Order;
  track: (id: string) => void;
}) {
  const p = t.preview,
    o = t.order,
    cancel = t.awaiting_confirmation === "cancel";
  const current = live?.order_id === o?.order_id ? live : o;
  const stale =
    p && (p.version !== cart.version || p.cart_id !== cart.cart_id || Date.parse(p.expires_at) <= Date.now());
  return (
    <article>
      <div className="bubble">{t.message}</div>
      <div className="sender">
        <Genie /> Genie
        {read && !loading && t.reply && <button className="reader" aria-label="Read reply aloud"
          onClick={() => read(t.reply)}><Volume2 size={16}/></button>}
      </div>
      {t.trace.length > 0 && (
        <details className="trace">
          <summary>
            {t.trace.some((x) => x.status === "error") ? (
              <TriangleAlert size={15} />
            ) : (
              <CheckCircle2 size={15} />
            )}
            {t.trace.map((x) => label(x.tool)).join(" → ")} <ChevronDown size={14} />
          </summary>
          {t.trace.map((x, i) => (
            <div key={i}>
              <b>{label(x.tool)}</b> · {x.latency_ms} ms <code>{x.tool}</code>
              <p>{x.summary}</p>
              {x.input && Object.keys(x.input).length > 0 && (
                <pre aria-label="Tool inputs">{JSON.stringify(x.input, null, 2)}</pre>
              )}
            </div>
          ))}
        </details>
      )}
      {loading && (t.running || !t.reply) && (
        <div className="thinking">
          <LoaderCircle size={16} />
          {t.running ? label(t.running) + "…" : "Thinking…"}
        </div>
      )}
      {t.numbered && t.options ? (
        <>
          {t.alternativeNotice && <p>{t.alternativeNotice}</p>}
          <p>{t.prompt ?? "Which would you like to add?"}</p>
          {t.options.map((d, i) => (
            <div className="dish" key={i}>
              <div>
                <b>
                  {i + 1}. {(t.servings ?? 1) > 1 && t.servings + " × "}{d.name} · {money(d.price * (t.servings ?? 1))}
                </b>
                <small>
                  {d.restaurant} · <Star size={12} /> {d.rating} · {d.eta_minutes} min
                </small>
                {!!d.allergens.length && <small>Contains {d.allergens.join(", ")}</small>}
                {d.preference && <small className="memory">{d.preference}</small>}
              </div>
              {(active || (!t.swap && t.result_id)) && (
                <button
                  className="secondary"
                  disabled={blocked}
                  aria-label={(t.swap ? "Replace with " : "Add ")+d.name+" from "+d.restaurant}
                  onClick={() => t.result_id && !t.swap
                    ? send("Add "+(t.servings ?? 1)+" × "+d.name+" from "+d.restaurant+".",
                      {result_id:t.result_id,dish_id:d.dish_id})
                    : send("Add the " + (["first", "second", "third"][i] || String(i + 1)) + " one.")}
                >
                  <Plus size={15} /> {t.swap ? "Replace" : "Add"}
                </button>
              )}
            </div>
          ))}
        </>
      ) : (
        <Markdown
          skipHtml
          allowedElements={["p", "strong", "em", "ol", "ul", "li", "br", "code", "h2", "h3", "blockquote"]}
        >
          {t.reply}
        </Markdown>
      )}
      {t.error && <p role="alert">{t.error}</p>}
      {active &&
        t.awaiting_confirmation &&
        (stale ? (
          <button className="secondary" onClick={() => send("preview order")}>
            Refresh order review
          </button>
        ) : (
          <div className="actions">
            <button className="primary" onClick={() => send("yes")}>
              {t.awaiting_confirmation === "budget" ? "Confirm budget" : cancel
                ? "Confirm cancellation"
                : p
                  ? (p.high_value_required ? "Approve " : "Place order · ") + money(p.total)
                  : "Confirm again & place order"}
            </button>
            <button className="secondary" onClick={() => send("no")}>
              {cancel ? "Keep order" : "Not now"}
            </button>
          </div>
        ))}
      {current && (
        <button className="secondary" aria-live="polite" onClick={() => track(current.order_id)}>
          View order · {current.status.toLowerCase().replaceAll("_", " ")}
          {current.remaining_eta_minutes ? " · " + current.remaining_eta_minutes + " min" : ""}
        </button>
      )}
    </article>
  );
}
