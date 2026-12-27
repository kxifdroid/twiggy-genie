import { useEffect, useState } from "react";
import {
  Check,
  ChevronRight,
  Clock3,
  Leaf,
  MapPin,
  Minus,
  Pencil,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { api, diets, money, stream, type Cart, type Order, type Past, type Prefs } from "./api";
import { EmptyBag } from "./art";
import { Dialog } from "./account";

export function CartPanel({
  cart,
  busy,
  edit,
  review,
}: {
  cart: Cart;
  busy: boolean;
  edit: (id: string, n: number) => void;
  review: () => void;
}) {
  return (
    <section className="panel cart">
      <header>
        <ShoppingBag size={21} />
        <h2>Your cart</h2>
        <span className="count">{cart.items.reduce((a, i) => a + i.quantity, 0)}</span>
      </header>
      {!cart.items.length ? (
        <div className="empty">
          <EmptyBag />
          <strong>Your cart is empty</strong>
          <p>
            Ask Genie for a recommendation
            <br />
            to get started.
          </p>
        </div>
      ) : (
        <>
          <h3>{cart.restaurant_name}</h3>
          {cart.items.map((i) => (
            <div className="line" key={i.dish_id}>
              <div className="between">
                <strong>{i.name}</strong>
                <b>{money(i.unit_price * i.quantity)}</b>
              </div>
              <div className="between">
                <div className="stepper">
                  <button
                    aria-label={"Decrease " + i.name}
                    disabled={busy}
                    onClick={() => edit(i.dish_id, i.quantity - 1)}
                  >
                    <Minus />
                  </button>
                  {i.quantity}
                  <button
                    aria-label={"Increase " + i.name}
                    disabled={busy || i.quantity >= 100}
                    onClick={() => edit(i.dish_id, i.quantity + 1)}
                  >
                    <Plus />
                  </button>
                </div>
                <button
                  className="icon"
                  aria-label={"Remove " + i.name}
                  disabled={busy}
                  onClick={() => edit(i.dish_id, 0)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
          <div className="between muted">
            <span>
              <Clock3 size={15} /> {cart.eta_minutes} min
            </span>{" "}
            Free delivery
          </div>
          <div className="between total">
            <strong>Total</strong>
            <b>{money(cart.total)}</b>
          </div>
          {cart.warnings.map((w) => (
            <p key={w} className="warn">
              {w === "BUDGET_OVERRIDE_REQUIRED"
                ? "Above your usual budget"
                : w.toLowerCase().replaceAll("_", " ")}
            </p>
          ))}
          <button className="primary full" disabled={busy} onClick={review}>
            Review order <ChevronRight size={18} />
          </button>
        </>
      )}
    </section>
  );
}

export function Preferences({ prefs, edit }: { prefs: Prefs; edit: () => void }) {
  return (
    <section className="panel preferences">
      <header>
        <h2>Food preferences</h2>
        <button className="icon" aria-label="Edit preferences" onClick={edit}>
          <Pencil size={16} />
        </button>
      </header>
      <div>
        <Leaf size={17} /> Diet <strong>{diets[prefs.diet]}</strong>
      </div>
      <div>
        <ShieldCheck size={17} /> Allergies{" "}
        <strong>{prefs.allergens.map((a) => a.replace("_", " ")).join(", ") || "None set"}</strong>
      </div>
      <div>
        <Wallet size={17} /> Budget <strong>{prefs.budget ? money(prefs.budget) : "None set"}</strong>
      </div>
    </section>
  );
}

const stages = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const titles: Record<string, string> = {
  PLACED: "Order placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};
export function Tracking({
  id,
  close,
  update,
}: {
  id: string;
  close: () => void;
  update: (order: Order) => void;
}) {
  const [order, set] = useState<Order>();
  const [ask, confirm] = useState(false);
  const [error, fail] = useState("");
  const [pending, wait] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let timer: number,
      ended = false;
    async function watch() {
      try {
        await stream("/orders/" + id + "/events", null, abort.signal, (_, data) => {
          const next = data as Order;
          if (abort.signal.aborted) return;
          set(next);
          update(next);
          fail("");
          ended = ["DELIVERED", "CANCELLED"].includes(next.status);
        });
      } catch {
        if (!abort.signal.aborted) fail("Reconnecting to live updates…");
      }
      if (!ended && !abort.signal.aborted) timer = window.setTimeout(watch, 2500);
    }
    void watch();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [id, update]);
  async function cancel() {
    wait(true);
    try {
      const result = await api<Order>("/orders/" + id + "/cancel", "POST", {});
      set(result);
      update(result);
      confirm(false);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const index = stages.indexOf(order?.status || "");
  return (
    <section className="panel tracker">
      <header>
        <MapPin size={20} />
        <h2>Order tracking</h2>
        <button className="icon" onClick={close} aria-label="Hide tracking">
          <X size={17} />
        </button>
      </header>
      {order ? (
        <>
          <h3>
            {order.restaurant_name} · {money(order.total)}
          </h3>
          <p>{order.items?.map((i) => i.quantity + " × " + i.name).join(", ")}</p>
          <strong aria-live="polite">
            {titles[order.status]}{" "}
            {order.remaining_eta_minutes ? " · " + order.remaining_eta_minutes + " min" : ""}
          </strong>
          {index >= 0 && (
            <ol>
              {stages.map((s, i) => (
                <li key={s} className={i <= index ? "reached" : ""}>
                  <span>{i <= index && <Check size={12} />}</span>
                  {titles[s]}
                </li>
              ))}
            </ol>
          )}
          {order.can_cancel &&
            (ask ? (
              <div className="between">
                <button className="link" disabled={pending} onClick={() => confirm(false)}>
                  Keep order
                </button>
                <button className="danger" disabled={pending} onClick={cancel}>
                  Confirm cancellation
                </button>
              </div>
            ) : (
              <button className="link danger" onClick={() => confirm(true)}>
                Cancel order
              </button>
            ))}
        </>
      ) : (
        !error && <p>Finding your order…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function Orders({ select, close }: { select: (id: string) => void; close: () => void }) {
  const [list, set] = useState<Past[]>();
  const [error, fail] = useState("");
  useEffect(() => {
    api<{ orders: Past[] }>("/orders")
      .then((r) => set(r.orders))
      .catch((e) => fail(e.message));
  }, []);
  return (
    <Dialog title="My orders" close={close}>
      {list?.length === 0 ? (
        <p>You haven’t placed an order yet.</p>
      ) : !list ? (
        <p>{error || "Loading orders…"}</p>
      ) : (
        list.map((o) => (
          <button key={o.id} className="past" onClick={() => select(o.id)}>
            <span>
              <b>
                {o.restaurant.name} · {money(o.total)}
              </b>
              <small>{o.items.map((i) => i.quantity + " × " + i.dishName).join(", ")}</small>
              <small>
                {new Date(o.createdAt).toLocaleString("en-IN")} · {titles[o.status]}
              </small>
            </span>
            <ChevronRight size={18} />
          </button>
        ))
      )}
    </Dialog>
  );
}
