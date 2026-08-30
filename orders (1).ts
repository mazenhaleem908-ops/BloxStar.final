import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { q, tx } from "./db.ts";
import { cardFee, round2, validQty } from "./pricing.ts";

/** Anything a browser sends that is NOT allowed to influence money or state. */
export const CLIENT_FORBIDDEN_FIELDS = [
  "price",
  "p",
  "total",
  "subtotal",
  "fee",
  "paid",
  "paymentVerified",
  "status",
  "stock",
  "admin",
  "is_admin",
  "role",
];

export type OrderStatus =
  | "pending_payment"
  | "paid"
  | "processing"
  | "delivered"
  | "cancelled"
  | "refunded";

export const ADMIN_ONLY_STATUSES: OrderStatus[] = [
  "paid",
  "processing",
  "delivered",
  "refunded",
];

export const STOCK_RELEASING: OrderStatus[] = ["cancelled", "refunded"];

export function orderCode(): string {
  return String(crypto.randomInt(100000, 999999));
}

export async function auditEvent(
  client: PoolClient | null,
  orderId: string | null,
  code: string,
  type: string,
  actor: string,
  detail: unknown = {},
) {
  const sql = `insert into order_events (order_id, code, event_type, actor, detail)
               values ($1,$2,$3,$4,$5)`;
  const params = [orderId, code, type, actor, JSON.stringify(detail ?? {})];
  if (client) await client.query(sql, params);
  else await q(sql, params);
}

export type CreateInput = {
  code?: string;
  intentId?: string;
  email: string;
  items: Array<{ id: number | string; q: unknown }>;
  robloxUser?: string;
  game?: string;
  paymentMethod?: string;
  data?: Record<string, any>;
};

export type CreateResult =
  | { ok: true; duplicate: boolean; order: any }
  | { ok: false; error: string; detail?: unknown };

/**
 * Creates exactly one pending order.
 * - prices come only from the products table
 * - stock rows are locked with SELECT ... FOR UPDATE and decremented atomically
 * - the intent id is unique, so a replayed request returns the original order
 */
export async function createOrder(input: CreateInput): Promise<CreateResult> {
  const intentId = String(input.intentId || input.code || "").slice(0, 80);
  if (!intentId) return { ok: false, error: "missing_intent" };
  if (!Array.isArray(input.items) || input.items.length === 0)
    return { ok: false, error: "empty_cart" };
  if (input.items.length > 50) return { ok: false, error: "too_many_lines" };

  // merge duplicate lines and validate quantities before touching the DB
  const wanted = new Map<number, number>();
  for (const line of input.items) {
    const id = Number(line?.id);
    if (!Number.isFinite(id) || !Number.isInteger(id) || id <= 0)
      return { ok: false, error: "invalid_product" };
    const qty = validQty(line?.q);
    if (qty === null) return { ok: false, error: "invalid_quantity" };
    wanted.set(id, (wanted.get(id) ?? 0) + qty);
  }
  for (const [, qty] of wanted) if (qty > 25) return { ok: false, error: "invalid_quantity" };

  try {
    return await tx(async (c) => {
      const existing = await c.query(
        "select * from orders where intent_id = $1",
        [intentId],
      );
      if (existing.rowCount) {
        return { ok: true as const, duplicate: true, order: await hydrate(c, existing.rows[0]) };
      }

      const ids = [...wanted.keys()].sort((a, b) => a - b); // stable lock order
      const products = await c.query(
        "select id, name, price, stock, available from products where id = any($1::bigint[]) order by id for update",
        [ids],
      );
      if (products.rowCount !== ids.length) return { ok: false as const, error: "invalid_product" };

      let subtotal = 0;
      const lines: Array<{ id: number; name: string; price: number; qty: number }> = [];
      for (const p of products.rows) {
        const qty = wanted.get(Number(p.id))!;
        if (!p.available) return { ok: false as const, error: "product_unavailable" };
        if (Number(p.stock) < qty)
          return { ok: false as const, error: "insufficient_stock", detail: { id: Number(p.id), stock: Number(p.stock) } };
        const price = round2(Number(p.price));
        subtotal += price * qty;
        lines.push({ id: Number(p.id), name: p.name, price, qty });
      }
      subtotal = round2(subtotal);
      const fee = cardFee(subtotal);
      const total = round2(subtotal + fee);

      for (const l of lines) {
        const upd = await c.query(
          "update products set stock = stock - $2 where id = $1 and stock >= $2 returning stock",
          [l.id, l.qty],
        );
        if (!upd.rowCount) return { ok: false as const, error: "insufficient_stock", detail: { id: l.id } };
      }

      let code = String(input.code || "").replace(/\D/g, "").slice(0, 12) || orderCode();
      const clash = await c.query("select 1 from orders where code = $1", [code]);
      if (clash.rowCount) code = orderCode();

      const safeData = sanitiseData(input.data);
      const inserted = await c.query(
        `insert into orders (code, intent_id, email, roblox_user, game, payment_method,
                             subtotal, fee, total, status, stock_released, data)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending_payment',false,$10)
         returning *`,
        [
          code,
          intentId,
          input.email.toLowerCase(),
          String(input.robloxUser ?? "").slice(0, 60) || null,
          String(input.game ?? "").slice(0, 20) || null,
          "moonpay",
          subtotal,
          fee,
          total,
          JSON.stringify(safeData),
        ],
      );
      const order = inserted.rows[0];
      for (const l of lines) {
        await c.query(
          `insert into order_items (order_id, product_id, name, unit_price, quantity, line_total)
           values ($1,$2,$3,$4,$5,$6)`,
          [order.id, l.id, l.name, l.price, l.qty, round2(l.price * l.qty)],
        );
      }
      await auditEvent(c, order.id, code, "order_created", input.email.toLowerCase(), {
        subtotal,
        fee,
        total,
      });
      return { ok: true as const, duplicate: false, order: await hydrate(c, order) };
    });
  } catch (e: any) {
    if (e?.code === "23505") {
      const rows = await q("select * from orders where intent_id = $1", [intentId]);
      if (rows.length) return { ok: true, duplicate: true, order: await hydrate(null, rows[0]) };
    }
    return { ok: false, error: "order_failed" };
  }
}

/** Strips every money/authority field a browser may try to inject. */
export function sanitiseData(data: unknown): Record<string, any> {
  const src = data && typeof data === "object" ? (data as Record<string, any>) : {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(src)) {
    if (CLIENT_FORBIDDEN_FIELDS.includes(k)) continue;
    if (k === "items" && Array.isArray(v)) {
      out.items = v.slice(0, 50).map((i: any) => ({ id: i?.id, n: i?.n, q: i?.q }));
      continue;
    }
    if (typeof v === "function") continue;
    out[k] = v;
  }
  return out;
}

export async function hydrate(c: PoolClient | null, order: any) {
  const run = async (sql: string, p: any[]) =>
    c ? (await c.query(sql, p)).rows : await q(sql, p);
  const items = await run(
    "select product_id as id, name as n, unit_price as p, quantity as q from order_items where order_id = $1",
    [order.id],
  );
  return {
    code: order.code,
    status: order.status,
    created_at: order.created_at,
    data: {
      ...(order.data ?? {}),
      code: order.code,
      email: order.email,
      status: order.status,
      subtotal: Number(order.subtotal),
      fee: Number(order.fee),
      total: Number(order.total),
      pay: order.payment_method,
      items: items.map((i: any) => ({ ...i, p: Number(i.p), q: Number(i.q) })),
    },
  };
}

export type TransitionResult =
  | { ok: true; changed: boolean; order: any }
  | { ok: false; error: string };

/**
 * Admin-authorised, idempotent status transition.
 * Stock is restored exactly once, guarded by orders.stock_released.
 */
export async function transitionOrder(
  code: string,
  next: OrderStatus,
  actor: string,
): Promise<TransitionResult> {
  return tx(async (c) => {
    const res = await c.query("select * from orders where code = $1 for update", [code]);
    if (!res.rowCount) return { ok: false as const, error: "not_found" };
    const order = res.rows[0];

    if (order.status === next) {
      return { ok: true as const, changed: false, order: await hydrate(c, order) };
    }
    if (["delivered", "refunded", "cancelled"].includes(order.status) && next !== "refunded") {
      return { ok: false as const, error: "terminal_status" };
    }

    let releasedNow = false;
    if (STOCK_RELEASING.includes(next) && !order.stock_released) {
      const items = await c.query(
        "select product_id, quantity from order_items where order_id = $1",
        [order.id],
      );
      for (const it of items.rows) {
        await c.query("update products set stock = stock + $2 where id = $1", [
          it.product_id,
          it.quantity,
        ]);
      }
      releasedNow = true;
    }

    const upd = await c.query(
      `update orders set status = $2,
              stock_released = stock_released or $3,
              paid_at = case when $2 = 'paid' and paid_at is null then now() else paid_at end,
              updated_at = now()
        where id = $1 returning *`,
      [order.id, next, releasedNow],
    );
    await auditEvent(c, order.id, code, `status_${next}`, actor, {
      from: order.status,
      stock_restored: releasedNow,
    });
    return { ok: true as const, changed: true, order: await hydrate(c, upd.rows[0]) };
  });
}
