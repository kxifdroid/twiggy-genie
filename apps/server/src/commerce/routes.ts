import { Router } from "express";
import { z } from "zod";
import type { Database } from "../db.ts";
import { webOnly } from "../auth.ts";
import { catalogue } from "./catalogue.ts";
import { changeCart, viewCart } from "./cart.ts";
import { placeOrder, previewOrder } from "./checkout.ts";
import { orderDetails, simulator, watchOrder } from "./orders.ts";
import { CommerceError } from "./rules.ts";

export function commerceRoutes(db: Database, schedule?: ReturnType<typeof simulator>["schedule"]) {
  const router = Router();
  router.get("/restaurants", async (req, res) => {
    res.json(await catalogue(db, res.locals.session.userId, req.query));
  });
  router.get("/restaurants/:id/menu", async (req, res) => {
    const id = z.string().regex(/^R\d{3}$/).parse(req.params.id);
    res.json(await catalogue(db, res.locals.session.userId, req.query, id));
  });
  router.get("/cart", async (_req, res) => {
    res.json(await viewCart(db, res.locals.session.userId));
  });
  router.post("/cart/items", async (req, res) => {
    res.json(await changeCart(db, res.locals.session.userId, { ...req.body, action: "add" }));
  });
  router.patch("/cart/items/:id", async (req, res) => {
    res.json(await changeCart(db, res.locals.session.userId, { ...req.body, action: "edit", dish_id: req.params.id }));
  });
  router.delete("/cart/items/:id", async (req, res) => {
    res.json(await changeCart(db, res.locals.session.userId, { ...req.body, action: "remove", dish_id: req.params.id }));
  });
  router.delete("/cart", async (req, res) => {
    res.json(await changeCart(db, res.locals.session.userId, { ...req.body, action: "clear" }));
  });
  router.put("/cart/budget", webOnly, async (req, res) => {
    res.json(await changeCart(db, res.locals.session.userId, { ...req.body, action: "budget" }));
  });
  router.post("/orders/preview", async (req, res) => {
    res.json(await previewOrder(db, res.locals.session.userId, req.body ?? {}));
  });
  router.post("/orders", async (req, res) => {
    const userId = res.locals.session.userId;
    const result = await placeOrder(db, userId, req.body);
    schedule?.(userId, result.order_id);
    res.status(201).json(result);
  });
  router.get("/orders", async (_req, res) => {
    const orders = await db.order.findMany({
      where: { userId: res.locals.session.userId }, orderBy: { createdAt: "desc" }, take: 30,
      select: { id: true, createdAt: true, status: true, total: true, restaurant: { select: { name: true } },
        items: { select: { dishName: true, quantity: true } } },
    });
    res.json({ orders });
  });
  router.get("/orders/:id/events", async (req, res) => {
    const userId = res.locals.session.userId;
    const id = z.uuid().parse(req.params.id);
    const first = await orderDetails(db, userId, id);
    if (res.destroyed) return;
    res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
    const push = (order: typeof first) => {
      if (res.destroyed || res.writableEnded) return;
      res.write("event: order\ndata: " + JSON.stringify(order) + "\n\n");
      if (["DELIVERED", "CANCELLED"].includes(order.status)) res.end();
    };
    const unsubscribe = watchOrder(userId, id, push);
    // Reconnect periodically to recheck auth and reconcile a missed simulator update.
    const timer = setTimeout(() => res.end(), 35000);
    res.on("close", () => { clearTimeout(timer); unsubscribe(); });
    push(first);
  });
  router.get("/orders/:id", async (req, res) => {
    res.json(await orderDetails(db, res.locals.session.userId, z.uuid().parse(req.params.id)));
  });
  router.post("/orders/:id/cancel", async (req, res) => {
    const input = z.strictObject({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
    const result = await orderDetails(db, res.locals.session.userId, z.uuid().parse(req.params.id), input);
    if (result.status !== "CANCELLED") throw new CommerceError("ORDER_NOT_CANCELLABLE");
    res.json(result);
  });
  return router;
}
