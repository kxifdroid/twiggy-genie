import type { Database } from "../db.ts";

// Read only completed purchases for this account. No address, payment, review or free-text fields.
export function deliveries(db: Database, userId: string) {
  return db.order.findMany({
    where: { userId, status: "DELIVERED" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 30,
    select: {
      id: true, restaurantId: true, restaurant: { select: { name: true, cuisine: true } },
      items: { orderBy: { dishId: "asc" }, select: { dishId: true, quantity: true } },
    },
  });
}
type History = Awaited<ReturnType<typeof deliveries>>;

export function usual(history: History, restaurant?: string, last = false) {
  const groups = new Map<string, { order: History[number]; count: number }>();
  for (const order of history) {
    if (restaurant && order.restaurant.name.toLowerCase() !== restaurant.toLowerCase()) continue;
    if (!order.items.length) continue;
    const key = JSON.stringify([order.restaurantId, order.items.map(i => [i.dishId, i.quantity])]);
    const entry = groups.get(key) ?? { order, count: 0 };
    entry.count++;
    groups.set(key, entry);
    if (last) break;
  }
  const [first, second] = [...groups.values()].sort((a, b) => b.count - a.count);
  if (!first) return { kind: "missing" } as const;
  if (first.count === second?.count) return { kind: "tie" } as const;
  return { kind: "match", ...first } as const;
}

// Rank only after the catalogue has filtered by request and eligibility.
// A bulk order counts once. Break frequency ties with the most recent delivery.
export function preferences(history: History) {
  const scores = new Map<string, number>();
  function credit(key: string, index: number) {
    scores.set(key, (scores.get(key) ?? 30 - index) + 31);
  }
  history.forEach((order, index) => {
    credit("store:" + order.restaurantId, index);
    credit("cuisine:" + order.restaurant.cuisine, index);
    for (const item of order.items) credit("dish:" + item.dishId, index);
  });
  return (dish: string, store: string, cuisine: string) => {
    const item = scores.get("dish:" + dish) ?? 0;
    const place = scores.get("store:" + store) ?? 0;
    const style = scores.get("cuisine:" + cuisine) ?? 0;
    return {
      // Each score is below 1000 for the 30-order window.
      score: item * 1_000_000 + place * 1000 + style,
      reason: item ? "Ordered before" : place ? "From a restaurant you’ve tried" :
        style ? "Based on your past " + cuisine + " orders" : undefined,
    };
  };
}
