// Only use public city centres. Never take a customer's coordinates or address.
const points: Record<string, string> = { Bengaluru:"12.97,77.59", Chennai:"13.08,80.27", Hyderabad:"17.39,78.49",
  Delhi:"28.61,77.21", Pune:"18.52,73.86", Mumbai:"19.08,72.88" };
type Condition = "rain" | "hot" | undefined;
const cache = new Map<string, { until: number; value: Promise<Condition> }>();
export async function weather(city: string, request = fetch): Promise<Condition> {
  if (process.env.GENIE_WEATHER !== "true" || !points[city]) return;
  const cached = cache.get(city);
  if (cached && cached.until > Date.now()) return cached.value;
  const [latitude, longitude] = points[city].split(",");
  const query = new URLSearchParams({ latitude, longitude, current:"temperature_2m,precipitation" });
  const value = request("https://api.open-meteo.com/v1/forecast?" + query, {
    redirect:"error", signal: AbortSignal.timeout(1200),
  }).then(async (r): Promise<Condition> => {
    if (!r.ok) return;
    const {current} = await r.json();
    if (typeof current?.precipitation === "number" && current.precipitation > 0) return "rain";
    if (typeof current?.temperature_2m === "number" && current.temperature_2m >= 32) return "hot";
  }).catch(() => undefined);
  cache.set(city, { until: Date.now() + 900_000, value });
  return value;
}
