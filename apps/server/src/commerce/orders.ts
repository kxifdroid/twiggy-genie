import type { Database } from "../db.ts";
import { CommerceError } from "./rules.ts";
import { EventEmitter } from "node:events";

const changes = new EventEmitter();
export function watchOrder(userId: string, id: string, listener: (order: Awaited<ReturnType<typeof orderDetails>>) => void) {
  const key = userId + "/" + id;
  changes.on(key, listener);
  return () => changes.off(key, listener);
}

const stages = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const seconds = [0, 15, 30, 60, 90];

export async function orderDetails(db: Database, userId: string, orderId: string, cancel?: { reason?: string }) {
  const detail = await db.$transaction(async tx => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM orders WHERE id = ${orderId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
    if (!rows.length) throw new CommerceError("ORDER_NOT_FOUND", 404);
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId }, include: { restaurant: { select: { name: true } } },
    });
    const items = await tx.orderItem.findMany({ where: { orderId }, orderBy: { dishId: "asc" } });
    const events = await tx.orderStatusHistory.findMany({ where: { orderId }, orderBy: { occurredAt: "asc" } });
    const now = new Date();
    const history = events.map(h => ({ status: h.status, occurred_at: h.occurredAt }));
    let status = order.status;
    const start = order.createdAt.getTime();
    if (status !== "CANCELLED") {
      for (let i = stages.indexOf(status) + 1; i < stages.length; i++) {
        const at = new Date(start + seconds[i] * 1000);
        if (at > now) break;
        status = stages[i];
        history.push({ status, occurred_at: at });
      }
    }
    const cancellable = status === "PLACED" || status === "ACCEPTED";
    if (cancel && cancellable) {
      status = "CANCELLED";
      history.push({ status, occurred_at: now });
    }
    if (status !== order.status) {
      await tx.order.update({ where: { id: orderId }, data: {
        status, ...(status === "CANCELLED" && { cancelledAt: now, cancellationReason: cancel?.reason }),
        history: { create: history.slice(events.length).map(h => ({ status: h.status, occurredAt: h.occurred_at })) },
      } });
    }
    const fraction = Math.max(0, 1 - (now.getTime() - start) / 90000);
    return { order_id: order.id, restaurant_name: order.restaurant.name, status, history,
      items: items.map(i => ({ dish_id: i.dishId, name: i.dishName, unit_price: i.unitPrice, quantity: i.quantity })),
      total: order.total, currency: "INR", can_cancel: cancellable && !cancel,
      remaining_eta_minutes: status === "CANCELLED" ? 0 : Math.ceil(fraction * (order.estimatedDeliveryAt.getTime() - start) / 60000) };
  });
  changes.emit(userId + "/" + orderId, detail);
  return detail;
}

// Run only while an order is active. Tracking and cancellation also reconcile elapsed time.
export function simulator(db: Database) {
  const running = new Set<string>();
  function schedule(userId: string, orderId: string) {
    if (running.has(orderId)) return;
    running.add(orderId);
    const tick = async () => {
      try {
        const order = await orderDetails(db, userId, orderId);
        if (order.status === "CANCELLED" || order.status === "DELIVERED") {
          running.delete(orderId);
          return;
        }
      } catch (error) {
        if (error instanceof CommerceError) {
          running.delete(orderId);
          return;
        }
        console.error("Order simulation failed, retrying");
      }
      setTimeout(tick, 15000).unref();
    };
    setTimeout(tick, 15000).unref();
  }
  async function resume() {
    const orders = await db.order.findMany({
      where: { status: { notIn: ["CANCELLED", "DELIVERED"] } }, select: { id: true, userId: true },
    });
    for (const order of orders) schedule(order.userId, order.id);
  }
  return { schedule, resume };
}
