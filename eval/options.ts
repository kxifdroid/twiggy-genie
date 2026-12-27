import { parseArgs } from "node:util";
import { estimate, inputReserve, outputLimit } from "../apps/server/src/genie/budget.ts";

export const reservation = estimate(inputReserve, outputLimit);
// Match the maximum number of SDK dispatches in one agent turn.
export const turnReservation = 4 * reservation;
export function options(args: string[], configured?: string) {
  const { values } = parseArgs({ args, options: {
    live: { type: "boolean" }, ids: { type: "string" }, budget: { type: "string" }, deployed: { type: "boolean" },
  } });
  const live = values.live === true;
  const deployed = values.deployed === true;
  if (deployed && !live) throw Error("--deployed requires --live");
  if (!live && values.budget !== undefined) throw Error("--budget requires --live");
  const ids = values.ids?.split(",").map(Number);
  if (ids?.some(n => !Number.isInteger(n) || n < 1 || n > 40)) throw Error("Use --ids=1,2,3 with IDs from 1 to 40");
  const cap = Number(values.budget ?? "0.10");
  if (!Number.isFinite(cap) || cap < reservation || cap > 0.25) throw Error("Budget must be between $0.00715 and $0.25");
  const budget = live ? Math.min(cap, Number(configured ?? 1)) : 0;
  if (live && (!Number.isFinite(budget) || budget < reservation)) throw Error("GENIE_BUDGET_USD does not allow a live call");
  if (deployed && budget < turnReservation) throw Error("Insufficient budget for a remote turn");
  return { live, budget, ids, deployed };
}
