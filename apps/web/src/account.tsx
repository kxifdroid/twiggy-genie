import { useEffect, useRef, useState, type ReactNode } from "react";
import { X, LogOut, MapPin } from "lucide-react";
import { api, diets, type Profile, type Prefs } from "./api";

export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="modal">
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

const cities = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"];
const allergens = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"];
export function Account({
  profile,
  prefs,
  setPrefs,
  close,
  connect,
  logout,
  settings,
}: {
  profile?: Profile;
  prefs: Prefs;
  setPrefs: (p: Prefs) => void;
  close: () => void;
  connect: (token: string) => Promise<void>;
  logout: () => void;
  settings: boolean;
}) {
  const [mode, setMode] = useState(settings ? "preferences" : "login");
  const [city, setCity] = useState(prefs.city);
  const [avoid, setAvoid] = useState(prefs.allergens);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const guest = profile && !profile.email;
  const address = city === prefs.city ? prefs.address : undefined;
  const [custom, setCustom] = useState(!!address && address.label !== "City center");
  async function submit(form: HTMLFormElement, tryGuest = false) {
    setBusy(true);
    setError("");
    const formData = new FormData(form);
    const field = (name: string) => String(formData.get(name) ?? "").trim();
    const data: Prefs = {
      city,
      allergens: avoid,
      diet: field("diet") || prefs.diet,
      budget: Number(field("budget")) || prefs.budget,
    };
    if (custom && !tryGuest)
      data.address = {
        label: "Home",
        address_text: field("address"),
        lat: Number(field("lat")),
        lng: Number(field("lng")),
      };
    try {
      if (mode === "preferences") {
        setPrefs(profile ? await api<Profile>("/profile", "PUT", data) : data);
        close();
      } else {
        const credentials = { email: field("email"), password: formData.get("password") };
        const { token } = await api<{ token: string }>(
          tryGuest ? "/eval/token" : "/auth/" + mode,
          "POST",
          tryGuest
            ? data
            : mode === "login"
              ? credentials
              : { ...credentials, name: field("name"), profile: data },
        );
        await connect(token);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={
        mode === "preferences"
          ? "Food preferences"
          : mode === "login"
            ? "Sign in to Twiggy"
            : "Create your account"
      }
      close={close}
    >
      {profile && (
        <p>
          {profile.email
            ? profile.name + " · " + profile.email
            : "Guest session · Preferences are fixed for this session."}
        </p>
      )}
      <form
        className="account"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
      >
        {mode === "signup" && (
          <label>
            Name
            <input required maxLength={80} name="name" autoComplete="name" />
          </label>
        )}
        {mode !== "preferences" && (
          <>
            <label>
              Email
              <input required type="email" name="email" autoComplete="email" />
            </label>
            <label>
              Password
              <input
                required
                minLength={12}
                maxLength={128}
                name="password"
                placeholder="At least 12 characters"
                type="password"
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
              />
            </label>
          </>
        )}
        {mode !== "login" && (
          <fieldset disabled={guest}>
            <label>
              Delivery city
              <select
                value={city}
                onChange={(e) => {
                  setCity(e.target.value);
                  setCustom(false);
                }}
              >
                {cities.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <div className="pair">
              <label>
                Diet
                <select name="diet" defaultValue={prefs.diet}>
                  {Object.entries(diets).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Budget (₹)
                <input
                  type="number"
                  name="budget"
                  min={1}
                  max={2147483647}
                  required
                  defaultValue={prefs.budget ?? 500}
                />
              </label>
            </div>
            <div>Allergies</div>
            <div className="chips">
              {allergens.map((a) => (
                <button
                  type="button"
                  aria-pressed={avoid.includes(a)}
                  key={a}
                  onClick={() =>
                    setAvoid((prev) => (prev.includes(a) ? prev.filter((v) => v !== a) : [...prev, a]))
                  }
                >
                  {a.replace("_", " ")}
                </button>
              ))}
            </div>
            {profile || mode === "signup" ? (
              <>
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={custom}
                    disabled={!!address && address.label !== "City center"}
                    onChange={(e) => setCustom(e.target.checked)}
                  />{" "}
                  Specify delivery address
                </label>
                {custom && (
                  <>
                    <label>
                      Street address
                      <input required name="address" defaultValue={address?.address_text} />
                    </label>
                    <div className="pair">
                      {["lat", "lng"].map((n, i) => (
                        <label key={n}>
                          {i ? "Longitude" : "Latitude"}
                          <input
                            type="number"
                            min={i ? -180 : -90}
                            max={i ? 180 : 90}
                            required
                            step="any"
                            name={n}
                            defaultValue={i ? address?.lng : address?.lat}
                          />
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </>
            ) : null}
            {!custom && (
              <small>
                <MapPin size={14} /> {city} city center is used for delivery estimates.
              </small>
            )}
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        {!guest && (
          <button className="primary" disabled={busy}>
            {busy
              ? "Please wait…"
              : mode === "preferences"
                ? "Save preferences"
                : mode === "login"
                  ? "Sign in"
                  : "Create account"}
          </button>
        )}
        {mode !== "preferences" && (
          <>
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => {
                setError("");
                setMode(mode === "login" ? "signup" : "login");
              }}
            >
              {mode === "login" ? "New to Twiggy? Create an account" : "Already registered? Sign in"}
            </button>
            {mode === "login" && (
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={(e) => void submit(e.currentTarget.form!, true)}
              >
                Try as guest · {city}
              </button>
            )}
          </>
        )}
        {profile && (
          <button type="button" className="link" onClick={logout}>
            <LogOut size={16} /> Sign out
          </button>
        )}
      </form>
    </Dialog>
  );
}
