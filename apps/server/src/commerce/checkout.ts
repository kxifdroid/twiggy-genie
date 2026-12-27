import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Database } from "../db.ts";
import { activeCart, customerFor, invalidate, summarize, withCustomer, type Tx } from "./cart.ts";
import { CommerceError, positive } from "./rules.ts";

export const previewInput = z.strictObject({ expected_cart_version: positive.optional(), address_id: z.uuid().optional() });
export const placement = z.strictObject({
  confirmation_id: z.uuid(), accept_budget_override: z.boolean().default(false),
  extra_confirmation_id: z.uuid().optional(),
});

async function review(tx: Tx, userId: string) {
  // Keep the reviewed menu prices and opening state stable until this transaction commits.
  await tx.$queryRaw`
    SELECT d.id FROM carts c
      JOIN cart_items i ON i.cart_id = c.id
      JOIN dishes d ON d.id = i.dish_id
      JOIN restaurants r ON r.id = d.restaurant_id
    WHERE c.user_id = ${userId}::uuid AND c.status = 'ACTIVE'
    ORDER BY d.id FOR SHARE OF d, r`;
  const customer = await customerFor(tx, userId);
  const cart = await activeCart(tx, userId);
  if (!cart?.items.length || !cart.restaurantId) throw new CommerceError("CART_EMPTY");
  const summary = summarize(cart, customer, true);
  const a = customer.address;
  const address = { id: a.id, label: a.label, address_text: a.addressText, city: a.city,
    lat: Number(a.lat), lng: Number(a.lng) };
  const snapshot = { restaurant_id: cart.restaurantId, items: summary.items, eta_minutes: summary.eta_minutes };
  return { cart, summary, address, snapshot };
}

export function previewOrder(db: Database, userId: string, raw: unknown) {
  const input = previewInput.parse(raw);
  return withCustomer(db, userId, async tx => {
    const { cart, summary, address, snapshot } = await review(tx, userId);
    if (input.address_id && input.address_id !== address.id) throw new CommerceError("ADDRESS_NOT_FOUND", 404);
    if (input.expected_cart_version && input.expected_cart_version !== cart.version) throw new CommerceError("CART_CHANGED");
    await invalidate(tx, cart.id);
    const confirmation = await tx.orderConfirmation.create({ data: {
      userId, cartId: cart.id, cartVersion: cart.version, total: summary.total,
      cartSnapshot: snapshot, addressSnapshot: address, constraintsSnapshot: summary.constraints,
      highValueRequired: summary.requires_extra_confirmation, budgetOverrideRequired: summary.budget_exceeded,
      expiresAt: new Date(Date.now() + 300_000),
    } });
    return { ...summary, subtotal: summary.total, delivery_fee: 0, delivery_address: address,
      cart_version: cart.version, confirmation_id: confirmation.id, expires_at: confirmation.expiresAt,
      budget_override_required: confirmation.budgetOverrideRequired, high_value_required: confirmation.highValueRequired,
      requires_confirmation: true };
  });
}

export async function placeOrder(db: Database, userId: string, raw: unknown) {
  if (!raw || typeof raw !== "object" || !("confirmation_id" in raw)) throw new CommerceError("CONFIRMATION_REQUIRED", 400);
  const input = placement.parse(raw);
  const result = await withCustomer(db, userId, async tx => {
    const c = await tx.orderConfirmation.findFirst({ where: { id: input.confirmation_id, userId } });
    if (!c) throw new CommerceError("INVALID_CONFIRMATION", 404);
    if (c.usedAt || c.status === "CONSUMED") throw new CommerceError("CONFIRMATION_ALREADY_USED");
    if (c.status === "INVALIDATED") throw new CommerceError("CART_CHANGED");
    if (c.status === "EXPIRED" || c.expiresAt.getTime() <= Date.now()) throw new CommerceError("CONFIRMATION_EXPIRED");
    const { cart, summary, address, snapshot } = await review(tx, userId);
    if (c.cartId !== cart.id || c.cartVersion !== cart.version || c.total !== summary.total ||
        !isDeepStrictEqual(c.cartSnapshot, snapshot) || !isDeepStrictEqual(c.addressSnapshot, address) ||
        !isDeepStrictEqual(c.constraintsSnapshot, summary.constraints)) throw new CommerceError("CART_CHANGED");
    if (summary.budget_exceeded && !input.accept_budget_override) throw new CommerceError("BUDGET_OVERRIDE_REQUIRED");
    const now = new Date();
    if (c.expiresAt <= now) throw new CommerceError("CONFIRMATION_EXPIRED");
    if (summary.total > 2000) {
      if (c.status === "PENDING") {
        const challenge = randomUUID();
        await tx.orderConfirmation.update({ where: { id: c.id }, data: {
          status: "EXTRA_CONFIRMATION_REQUIRED", extraConfirmationId: challenge, extraExpiresAt: c.expiresAt,
        } });
        // Commit the challenge before returning an HTTP conflict to the caller.
        return new CommerceError("EXTRA_CONFIRMATION_REQUIRED", 409, {
          extra_confirmation_id: challenge, total: summary.total, expires_at: c.expiresAt,
        });
      }
      if (!c.extraExpiresAt || c.extraExpiresAt <= now) throw new CommerceError("CONFIRMATION_EXPIRED");
      if (!input.extra_confirmation_id || c.extraConfirmationId !== input.extra_confirmation_id)
        throw new CommerceError("INVALID_EXTRA_CONFIRMATION");
    }
    await tx.orderConfirmation.update({ where: { id: c.id }, data: { status: "CONSUMED", usedAt: now } });
    const order = await tx.order.create({ data: {
      userId, restaurantId: snapshot.restaurant_id, confirmationId: c.id, total: summary.total,
      deliveryAddress: address, createdAt: now,
      estimatedDeliveryAt: new Date(now.getTime() + summary.eta_minutes * 60000),
      items: { create: summary.items.map(i => ({
        dishId: i.dish_id, dishName: i.name, quantity: i.quantity, unitPrice: i.unit_price,
      })) },
      history: { create: { status: "PLACED", occurredAt: now } },
    } });
    await tx.cart.update({ where: { id: cart.id }, data: { status: "CONVERTED" } });
    return { order_id: order.id, status: order.status, total: order.total, currency: "INR",
      eta_minutes: summary.eta_minutes, estimated_delivery_at: order.estimatedDeliveryAt };
  });
  if (result instanceof CommerceError) throw result;
  return result;
}
