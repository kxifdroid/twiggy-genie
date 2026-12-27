export const meals = ["breakfast", "lunch", "snacks", "dinner", "late night"] as const;
export type Meal = typeof meals[number];
export function mealAt(now = new Date()): Meal {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(now));
  return h < 5 || h >= 23 ? "late night" : h < 11 ? "breakfast" : h < 16 ? "lunch" : h < 19 ? "snacks" : "dinner";
}
const choices: Record<Meal, RegExp> = {
  breakfast: /dosa|idli|poha|upma|paratha|vada|oats|fruit|uttapam/i,
  lunch: /thali|rice|biryani|dal|rajma|meal|roti/i,
  snacks: /chaat|pav|samosa|roll|tikki|pakora|chikki|bhel|vada/i,
  dinner: /curry|paneer|biryani|thali|dal|noodle|roti/i,
  "late night": /soup|roll|idli|salad|custard|khichdi|dosa/i,
};
export function mealRank(name: string, meal: Meal, weather?: "rain" | "hot") {
  const fit = choices[meal].test(name);
  const rain = weather === "rain" && /soup|samosa|pakora|chai|vada/i.test(name);
  const hot = weather === "hot" && /fruit|salad|curd|lassi|ice cream/i.test(name);
  return { score: Number(fit) * 2 + Number(rain || hot),
    reason: rain ? "Rainy day pick" : hot ? "Warm weather pick" : fit ? "Suggested for " + meal : undefined };
}
