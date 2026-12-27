import { limits, tighten, type Limits } from "./rules.ts";
import { allergen } from "../profile.ts";

const ingredient = /tree[ _-]?nuts?|peanuts?|eggs?|dairy|gluten|shellfish|soy/.source;
const excluded = new RegExp(
  "\\b(?:without|no|avoid|allergic to|exclude)\\s+(" + ingredient + ")(?=\\b)" +
  "((?:\\s*(?:,|and|or)\\s*(?:" + ingredient + ")\\b)*)|\\b(" + ingredient + ")[ -]free\\b", "g");

// Only strip a restriction from search text when we also enforce it structurally.
// Deliberately keep unknown words, negations, dish ingredients and restaurant numbers.
export function parseSearch(text: string) {
  let rules: Limits = {};
  function apply(extra: Limits) {
    rules = tighten(rules, limits.parse(extra));
    return " ";
  }
  let servings: number | undefined;
  const term = text.normalize("NFKC").toLowerCase()
    .replace(/\bsea food\b/g, "seafood")
    .replace(/\bfor (two|[1-9]\d?|100)\b|^(?:order |get me )?([1-9]\d?|100) (?=[a-z])/g,
      (_, count, prefix) => {
        servings = count === "two" ? 2 : Number(count ?? prefix);
        return " ";
      })
    .replace(/\b(?:non[- ]?veg(?:etarian)?|eggetarian)\b/g, word => word === "eggetarian"
      ? apply({ diet: "eggetarian" }) : "nonveg")
    .replace(/\b(jain|veg(?:etarian)?)\b/g, word => apply({ diet: word === "jain" ? "jain" : "veg" }))
    .replace(excluded, (_, first, rest, single) => {
      const names = single ? [single] : (first + rest).split(/\s*(?:,|and|or)\s*/);
      return apply({ exclude_allergens: names.map((name: string) => allergen.parse(name.replace(/^treenut/, "tree_nut"))) });
    })
    .replace(/\b(?:in|within|under|up to|at most)\s+(\d{1,9})\s*(?:minutes?|mins?)\b/g,
      (_, n) => Number(n) ? apply({ max_eta_minutes: Number(n) }) : _)
    .replace(/\b(?:under|below|within|up to|at most|max(?:imum)?)\s*(?:₹|rs\.?|inr)?\s*(\d{1,9})(?![\d.,]\d|\w)/g,
      (_, n) => Number(n) ? apply({ max_total: Number(n) }) : _)
    .replace(/\b(?:not spicy|non[- ]spicy|mild|spicy)\b/g, word => word === "spicy"
      ? apply({ min_spice_level: 4 }) : apply({ max_spice_level: 2 }))
    .replace(/\b(?:find|show|get|suggest|recommend)(?: me)?\b|\b(?:i want|i am|that arrives|order|a|an|some|something|options?|choices?|please|food|meal|lunch|dinner|cuisine|dishes|dish)\b/g, " ")
    .replace(/\bfor (?:the office|a group|a party)\b/g, " ")
    .replace(/[.,!?]/g, " ").replace(/\s+/g, " ").trim();
  return { term, rules, servings };
}

const aliases = new Map(Object.entries({
  dessert: "desserts", sweet: "desserts", sweets: "desserts", mithai: "desserts",
  biryanis: "biryani", biriyani: "biryani", biriyanis: "biryani", biryanee: "biryani",
  dosas: "dosa", dosai: "dosa", idlis: "idli", idly: "idli", sambhar: "sambar",
  prawns: "prawn", shrimp: "prawn", shrimps: "prawn", curries: "curry", chillies: "chilli",
  chili: "chilli", brownies: "brownie", custards: "custard", jamuns: "jamun", salads: "salad",
  rolls: "roll", parathas: "paratha", noodle: "noodles", thalis: "thali", eggs: "egg",
  light: "healthy",
}));

export function keywords(value: string) {
  return value.toLowerCase().replace(/\bras malai\b/g, "rasmalai").replace(/\bsea food\b/g, "seafood")
    .split(/[\s()-]+/).filter(Boolean).map(word => aliases.get(word) ?? word);
}

export function cuisineName(value: string) {
  const name = keywords(value.replace(/\s+(?:food|cuisine)$/i, "")).join(" ");
  return name === "street" ? "street food" : name;
}

// Fallback requires every meaningful token. Never widen an unknown dish to its cuisine.
export function matchesKeywords(words: string[], name: string, cuisine: string) {
  const available = new Set([...keywords(name), ...keywords(cuisine)]);
  return words.every(word => available.has(word));
}
