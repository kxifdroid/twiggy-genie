import { KeyDialog } from "./key";
import type { PersonalAI } from "../../personal";
import { KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useVoice } from "./voice";
import { Mic, Square, VolumeX } from "lucide-react";
import {
  ArrowUp,
  ChevronDown,
  MapPin,
  ReceiptText,
  ShoppingBag,
  SquarePen,
  UserRound,
  X,
} from "lucide-react";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/fraunces/wght-italic.css";
import "./style.css";
import { Brand } from "./art";
import { Account } from "./account";
import { CartPanel, Orders, Preferences, Tracking } from "./panels";
import { Exchange, Welcome } from "./chat";
import {
  api,
  empty,
  initial,
  stream,
  type Answer,
  type Selection,
  type Cart,
  type Order,
  type Profile,
  type Trace,
  type Turn,
} from "./api";

function Workspace({ reset }: { reset: () => void }) {
  const [profile, user] = useState<Profile>();
  const [prefs, preferences] = useState(initial);
  const [cart, setCart] = useState(empty);
  const [dialog, show] = useState("");
  const [drawer, open] = useState(false);
  const [tracking, watch] = useState("");
  const [live, update] = useState<Order>();
  const [draft, write] = useState("");
  const [personal,setPersonal] = useState<PersonalAI>();
  const voice = useVoice(draft, write,personal);
  const startCloud = () => profile ? voice.record() : show("login");
  const sending = useRef(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, wait] = useState(!!sessionStorage.getItem("twiggy.token"));
  const [streaming, respond] = useState(false);
  const [error, fail] = useState("");
  const input = useRef<HTMLTextAreaElement>(null),
    log = useRef<HTMLDivElement>(null),
    sidebar = useRef<HTMLElement>(null);
  const controller = useRef(new AbortController());
  const version = useRef(0);
  const last = turns.at(-1);
  const close = () => show("");
  const settings = () => show("settings");
  const report = (e: unknown) => fail((e as Error).message);
  function logout() {
    void api("/auth/logout", "POST").catch(() => {});
    reset();
  }
  async function connect(token: string) {
    sessionStorage.setItem("twiggy.token", token);
    const p = await api<Profile>("/profile");
    user(p);
    preferences(p);
    close();
    const saved = sessionStorage.getItem("twiggy.chat." + p.user_id);
    if (saved) {
      const state = JSON.parse(saved);
      setTurns(state.turns);
      watch(state.tracking);
    }
    input.current?.focus();
  }
  useEffect(() => {
    const token = sessionStorage.getItem("twiggy.token");
    if (token)
      void connect(token)
        .catch(report)
        .finally(() => wait(false));
    window.addEventListener("twiggy:expired", reset);
    return () => {
      controller.current.abort();
      window.removeEventListener("twiggy:expired", reset);
    };
  }, []);
  useEffect(() => {
    if (!profile || busy) return;
    try {
      sessionStorage.setItem(
        "twiggy.chat." + profile.user_id,
        JSON.stringify({ turns: turns.slice(-40), tracking }),
      );
    } catch {}
  }, [turns, tracking, profile, busy]);
  useEffect(() => {
    if (!profile || busy) return;
    const stamp = ++version.current;
    async function refresh() {
      if (document.hidden) return;
      try {
        const data = await api<Cart>("/cart");
        if (stamp === version.current) setCart(data);
      } catch (e) {
        if (stamp === version.current) report(e);
      }
    }
    void refresh();
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      version.current++;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [profile, busy]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns]);
  function track(id: string) {
    watch(id);
    close();
    open(matchMedia("(max-width: 850px)").matches);
    sidebar.current?.scrollTo(0, 0);
  }
  async function edit(id: string, n: number) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      setCart(
        await api<Cart>("/cart/items/" + encodeURIComponent(id), n ? "PATCH" : "DELETE", {
          quantity: n || undefined,
          expected_cart_version: cart.version,
        }),
      );
    } catch (e) {
      report(e);
    } finally {
      wait(false);
    }
  }
  async function send(message: string, selection?:Selection) {
    message = message.trim();
    if (!message || busy || sending.current || voice.listening) return;
    if (/\bsk-[\w-]{20,}/.test(message)) {
      write("");
      fail("Keep API keys out of chat. Use the API key button in the top bar.");
      return;
    }
    if (!profile) {
      write(message);
      show("login");
      return;
    }
    sending.current = true;
    voice.silence();
    controller.current = new AbortController();
    open(false);
    wait(true);
    respond(true);
    write("");
    fail("");
    let done = false;
    let turn: Turn = { message, reply: "", trace: [], conversation_id: last?.conversation_id };
    function append(change: Partial<Turn>) {
      turn = { ...turn, ...change };
      setTurns([...turns, turn]);
    }
    append({});
    try {
      await stream(
        "/chat",
        { message, selection, conversation_id: turn.conversation_id, stream: true },
        AbortSignal.any([controller.current.signal, AbortSignal.timeout(105_000)]),
        (event, data) => {
          switch (event) {
            case "conversation":
              append(data as Pick<Answer, "conversation_id">);
              break;
            case "text":
              append({ reply: turn.reply + (data as { delta: string }).delta });
              break;
            case "tool_start":
              append({ running: (data as Trace).tool });
              break;
            case "tool_result":
              append({ running: undefined, trace: [...turn.trace, data as Trace] });
              break;
            case "done": {
              const a = data as Answer;
              append({ ...a, running: undefined });
              done = true;
              if (voice.auto) voice.speak(a.reply);
              if (a.cart) setCart(a.cart);
              if (a.order) {
                if (a.trace.some((x) => x.tool === "place_order" && x.status === "ok")) setCart(empty);
                update(a.order);
                track(a.order.order_id);
              }
            }
          }
        },
        personal,
      );
      if (!done) throw new Error("Connection interrupted. Check your cart and orders before retrying.");
    } catch (e) {
      append({ running: undefined, error: controller.current.signal.aborted ?
        "Stopped. Check your cart and orders before repeating a change." : (e as Error).message });
    } finally {
      wait(false);
      sending.current = false;
      respond(false);
      input.current?.focus();
    }
  }
  return (
    <>
      <nav>
        <div className="wrap">
          <Brand />
          <button className="location" onClick={settings}>
            <MapPin size={17} />
            {prefs.city}
            <ChevronDown size={14} />
          </button>
          <div className="spacer" />
          <button className={"history keyButton"+(personal?" connected":"")} disabled={busy || voice.listening}
            title={personal ? "Using your key · "+personal.model : "Use your own OpenAI API key"}
            aria-label={"Bring your own API key (BYOK)"+(personal ? ", using "+personal.model : "")}
            onClick={()=>show("key")}>
            <KeyRound size={18}/><span className="keyLong">Bring your own API key (BYOK)</span><span className="keyShort">BYOK</span>
          </button>
          <button
            aria-label="My orders"
            className="history"
            onClick={() => show(profile ? "orders" : "login")}
          >
            <ReceiptText size={18} />
            <span>My orders</span>
          </button>
          <button className="mobile" aria-label="Open cart" onClick={() => open(true)}>
            <ShoppingBag size={19} />
            {cart.items.length || ""}
          </button>
          <button
            className="signin"
            disabled={busy}
            aria-label={profile ? "Account" : "Sign in"}
            onClick={() => show(profile ? "settings" : "login")}
          >
            <UserRound size={17} />
            <span>{profile ? (profile.email ? profile.name.split(" ")[0] : "Guest") : "Sign in"}</span>
          </button>
        </div>
      </nav>
      <main className="wrap">
        <section className="chat">
          {!!turns.length && (
            <div className="toolbar">
              <button
                disabled={busy}
                onClick={() => {
                  voice.cancel();
                  setTurns([]);
                  write("");
                  fail("");
                }}
              >
                <SquarePen size={16} /> New chat
              </button>
            </div>
          )}
          <div className="scroll" ref={log}>
            {!turns.length ? (
              <Welcome
                signedIn={!!profile}
                choose={(s) => {
                  if (voice.listening) return;
                  write(s);
                  input.current?.focus();
                }}
              />
            ) : (
              <div className="messages" role="log">
                {turns.map((t, i) => (
                  <Exchange
                    key={i}
                    turn={t}
                    cart={cart}
                    send={send}
                    live={live}
                    track={track}
                    blocked={busy || voice.listening}
                    active={t === last && !busy && !voice.listening && !t.error}
                    read={voice.canSpeak && !voice.listening ? voice.speak : undefined}
                    loading={t === last && streaming && !t.error}
                  />
                ))}
              </div>
            )}
          </div>
          <footer>
            <div className="voiceTools">
              {voice.available && <select aria-label="Speech language" value={voice.lang} disabled={voice.listening}
                onChange={e => voice.language(e.target.value)}>
                <option value="en-IN">English · India</option><option value="hi-IN">Hindi · India</option>
                <option value="mixed">Hinglish</option>
                {voice.canRecord && <option value="auto">Auto · cloud</option>}
              </select>}
              {voice.canRecord && voice.native && voice.lang!=="auto" && !voice.listening &&
                <button disabled={busy} onClick={startCloud}>Cloud dictation</button>}
              {voice.canSpeak && voice.voices.length>0 && <select aria-label="Playback voice" value={voice.voiceId}
                onChange={e=>voice.choose(e.target.value)}>
                <option value="">Auto voice</option>
                {voice.voices.map(v=><option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
              </select>}
              {voice.canSpeak && <label><input type="checkbox" checked={voice.auto}
                onChange={e => { voice.automatic(e.target.checked); if (!e.target.checked) voice.silence(); }} /> Read replies aloud</label>}
              {voice.speaking && <button onClick={voice.silence}><VolumeX size={16}/> Stop audio</button>}
              {voice.listening && <button onClick={voice.cancel}>Cancel dictation</button>}
              {streaming && <button onClick={() => controller.current.abort()}>Stop reply</button>}
            </div>
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void send(draft);
              }}
            >
              {voice.available && <button type="button" className="mic" disabled={busy || (voice.listening && !["Recording","Listening"].includes(voice.phase))}
                title={voice.listening ? "Stop listening" : voice.native && voice.lang!=="auto" ? "Dictate with browser" : "Cloud dictation"}
                aria-label={voice.listening ? "Stop listening" : "Start dictation"} aria-pressed={voice.listening}
                onClick={voice.listening ? voice.stop : voice.native && voice.lang!=="auto" ? voice.start : startCloud}>
                {voice.listening ? <Square size={16}/> : <Mic size={20}/>}
              </button>}
              <textarea
                readOnly={voice.listening}
                ref={input}
                aria-label="Message Genie"
                maxLength={1000}
                rows={1}
                placeholder="Tell Genie what you’re craving…"
                value={draft}
                onChange={(e) => write(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(draft);
                  }
                }}
              />
              <button className="primary" aria-label="Send message" disabled={busy || voice.listening || !draft.trim()}>
                <ArrowUp size={23} />
              </button>
            </form>
            <small role="status">{voice.listening ? (["Recording","Listening"].includes(voice.phase) ? voice.phase+" · "+voice.seconds+" / 15s" : voice.phase+"…") :
              voice.notice || (voice.available ? (voice.native && voice.lang!=="auto" ? "Mic uses browser speech · Cloud dictation uses OpenAI with consent." : "Cloud dictation uses OpenAI with consent.") :
                "Demo orders · Dictation unavailable in this browser.")}</small>
          </footer>
        </section>
        {drawer && <button className="overlay mobile" aria-label="Dismiss" onClick={() => open(false)} />}
        <aside
          ref={sidebar}
          className={drawer ? "shown" : ""}
          onKeyDown={(e) => {
            if (e.key === "Escape") open(false);
          }}
        >
          <button className="mobile icon" aria-label="Close cart" onClick={() => open(false)}>
            <X />
          </button>
          {tracking && <Tracking key={tracking} id={tracking} close={() => watch("")} update={update} />}
          <CartPanel cart={cart} busy={busy} edit={edit} review={() => send("preview order")} />
          <Preferences prefs={prefs} edit={settings} />
        </aside>
      </main>
      {error && (
        <button className="toast" role="alert" onClick={() => fail("")}>
          {error}
          <X size={16} />
        </button>
      )}
      {dialog === "key" ? <KeyDialog current={personal} close={close} apply={value=>{
        setPersonal(value);
        close();
      }}/> : dialog === "orders" ? (
        <Orders close={close} select={track} />
      ) : (
        dialog && (
          <Account
            settings={dialog === "settings"}
            profile={profile}
            prefs={prefs}
            close={close}
            connect={connect}
            logout={logout}
            setPrefs={(p) => {
              preferences(p);
              if (profile) {
                user({ ...profile, ...p });
                if (last?.awaiting_confirmation === "checkout")
                  setTurns([
                    ...turns.slice(0, -1),
                    {
                      ...last,
                      awaiting_confirmation: null,
                      error: "Preferences changed. Review the order again.",
                    },
                  ]);
              }
            }}
          />
        )
      )}
    </>
  );
}

function App() {
  const [key, next] = useState(0);
  return (
    <Workspace
      key={key}
      reset={() => {
        for (const k of Object.keys(sessionStorage))
          if (k.startsWith("twiggy.")) sessionStorage.removeItem(k);
        next((n) => n + 1);
      }}
    />
  );
}
createRoot(document.getElementById("root")!).render(<App />);
