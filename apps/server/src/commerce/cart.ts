import { z } from "zod";
import type { Prisma } from "../../../../generated/prisma/client.ts";
import type { Database } from "../db.ts";
import { checkBudget, checkStore, CommerceError, dishId, limits, positive, quantity, tighten,
  travelMinutes, violation, type Customer } from "./rules.ts";

export type Tx = Prisma.TransactionClient;
const version = { expected_cart_version: z.int().nonnegative().optional() };
const changes = { ...version, constraints: limits.optional() };
export const mutation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("add"), dish_id: dishId, quantity: quantity.default(1), ...changes }),
  z.strictObject({ action: z.literal("edit"), dish_id: dishId, replacement_dish_id: dishId.optional(),
    quantity: quantity.optional(), ...changes }),
  z.strictObject({ action: z.literal("remove"), dish_id: dishId, ...version }),
  z.strictObject({ action: z.literal("clear"), ...version }),
  z.strictObject({ action: z.literal("budget"), max_total: positive, expected_cart_version: positive }),
]);

// Serialize one customer's writes, including concurrent first additions and profile changes.
export function withCustomer<T>(db: Database, userId: string, run: (tx: Tx) => Promise<T>) {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT user_id FROM user_profiles WHERE user_id = ${userId}::uuid FOR UPDATE`;
    return run(tx);
  });
}

export async function customerFor(tx: Tx, userId: string): Promise<Customer> {
  const profile = await tx.userProfile.findUniqueOrThrow({ where: { userId } });
  const address = await tx.address.findFirstOrThrow({ where: { userId, isDefault: true } });
  return { profile, address };
}

export function activeCart(tx: Tx, userId: string) {
  return tx.cart.findFirst({ where: { userId, status: "ACTIVE" },
    include: {
      restaurant: { select: { id: true, name: true, city: true, cuisine: true, rating: true, isOpen: true, lat: true, lng: true } },
      items: { include: { dish: true }, orderBy: { dishId: "asc" } },
    },
  });
}
type LoadedCart = Awaited<ReturnType<typeof activeCart>>;

export function summarize(cart: LoadedCart, customer: Customer, enforce = false) {
  const rules = limits.parse(cart?.constraints ?? {});
  const store = cart?.restaurant;
  const travel = store ? travelMinutes(store, customer.address) : 0;
  const items = (cart?.items ?? []).map(({ dish, quantity }) => ({
    dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: quantity * dish.price,
  }));
  const total = items.reduce((sum, i) => sum + i.line_total, 0);
  const budget = customer.profile.defaultBudget;
  const over = budget !== null && total > budget;
  const warnings: string[] = [];
  try {
    if (store) checkStore(store, customer);
    for (const { dish } of cart?.items ?? []) {
      if (dish.restaurantId !== store?.id) throw new CommerceError("RESTAURANT_MISMATCH");
      const error = violation(dish, customer.profile, rules, travel + dish.prepMinutes);
      if (error) throw error;
    }
    checkBudget(total, rules);
  } catch (e) {
    // A later profile or availability change must never prevent viewing or removing items.
    if (enforce || !(e instanceof CommerceError)) throw e;
    warnings.push(e.code);
  }
  if (over) warnings.push("BUDGET_OVERRIDE_REQUIRED");
  return {
    cart_id: cart?.id ?? null, version: cart?.version ?? 0,
    restaurant_id: store?.id ?? null, restaurant_name: store?.name ?? null,
    items, total, currency: "INR", constraints: rules, warnings,
    eta_minutes: travel + Math.max(0, ...(cart?.items ?? []).map(i => i.dish.prepMinutes)),
    budget_exceeded: over, requires_extra_confirmation: total > 2000,
  };
}

export async function invalidate(tx: Tx, cartId: string) {
  await tx.orderConfirmation.updateMany({
    where: { cartId, status: { in: ["PENDING", "EXTRA_CONFIRMATION_REQUIRED"] } },
    data: { status: "INVALIDATED" },
  });
}

export async function viewCart(db: Database, userId: string) {
  return summarize(await activeCart(db, userId), await customerFor(db, userId));
}

// A repeat is one versioned mutation. A single ineligible line rolls back the entire basket.
export function repeatDelivered(db: Database, userId: string, orderId: string, raw: unknown) {
  const input = z.strictObject({
    dish_id: dishId, constraints: limits.optional(), expected_cart_version: z.int().nonnegative(),
  }).parse(raw);
  return withCustomer(db, userId, async tx => {
    const order = await tx.order.findFirst({
      where: { id: orderId, userId, status: "DELIVERED" },
      select: { restaurantId: true, confirmation: { select: { constraintsSnapshot: true } },
        items: { orderBy: { dishId: "asc" }, select: { dishId: true, dishName: true, quantity: true,
          dish: { select: { name: true } } } } },
    });
    if (order?.items[0]?.dishId !== input.dish_id || order.items.some(i => i.dishName !== i.dish.name))
      throw new CommerceError("ORDER_NOT_AVAILABLE", 404);
    const current = await activeCart(tx, userId);
    if ((current?.version ?? 0) !== input.expected_cart_version) throw new CommerceError("CART_CHANGED");
    if (current?.items.length) throw new CommerceError("CART_NOT_EMPTY");
    const cart = current ?? await tx.cart.create({ data: { userId } });
    const constraints = tighten(tighten(limits.parse(cart.constraints),
      limits.parse(order.confirmation.constraintsSnapshot)), input.constraints);
    await tx.cart.update({ where: { id: cart.id }, data: {
      restaurantId: order.restaurantId, version: { increment: 1 }, constraints,
      items: { create: order.items.map(i => ({ dishId: i.dishId, quantity: quantity.parse(i.quantity) })) },
    } });
    await invalidate(tx, cart.id);
    return summarize(await activeCart(tx, userId), await customerFor(tx, userId), true);
  });
}

export async function changeCart(db: Database, userId: string, raw: unknown) {
  const input = mutation.parse(raw);
  return withCustomer(db, userId, async tx => {
    const current = await activeCart(tx, userId);
    if (input.expected_cart_version !== undefined && (current?.version ?? 0) !== input.expected_cart_version)
      throw new CommerceError("CART_CHANGED");
    if (!current && input.action !== "add") throw new CommerceError("CART_EMPTY");
    const cart = current ?? await tx.cart.create({ data: { userId } });
    const cartId = cart.id;
    let restaurantId = cart.restaurantId;
    let rules = limits.parse(cart.constraints);
    const items = current?.items ?? [];
    const removing = input.action === "remove" || input.action === "clear";
    if (input.action === "budget") {
      rules.max_total = input.max_total;
    } else if (removing) {
      const removed = await tx.cartItem.deleteMany({ where: {
        cartId, ...(input.action === "remove" && { dishId: input.dish_id }),
      } });
      if (!removed.count) throw new CommerceError("ITEM_NOT_FOUND", 404);
      if (removed.count === items.length) {
        restaurantId = null;
        rules = {};
      }
    } else {
      rules = tighten(rules, input.constraints);
      const old = items.find(i => i.dishId === input.dish_id);
      let target = input.dish_id;
      let count: number;
      if (input.action === "edit") {
        if (!old) throw new CommerceError("ITEM_NOT_FOUND", 404);
        if (!input.replacement_dish_id && !input.quantity) throw new CommerceError("INVALID_INPUT", 400);
        target = input.replacement_dish_id ?? target;
        count = input.quantity ?? old.quantity;
        if (target !== old.dishId) {
          if (items.some(i => i.dishId === target)) throw new CommerceError("DUPLICATE_ITEM");
          await tx.cartItem.delete({ where: { id: old.id } });
        }
      } else {
        count = quantity.parse((old?.quantity ?? 0) + input.quantity);
      }
      const dish = await tx.dish.findUnique({ where: { id: target } });
      if (!dish) throw new CommerceError("DISH_NOT_FOUND", 404);
      if (restaurantId && restaurantId !== dish.restaurantId) throw new CommerceError("RESTAURANT_MISMATCH");
      restaurantId = dish.restaurantId;
      await tx.cartItem.upsert({
        where: { cartId_dishId: { cartId, dishId: target } },
        create: { cartId, dishId: target, quantity: count }, update: { quantity: count },
      });
    }
    await tx.cart.update({ where: { id: cartId },
      data: { restaurantId, version: { increment: 1 }, constraints: rules } });
    await invalidate(tx, cartId);
    // Rejecting here rolls back every write, including a failed swap or stale preview invalidation.
    return summarize(await activeCart(tx, userId), await customerFor(tx, userId), !removing);
  });
}
