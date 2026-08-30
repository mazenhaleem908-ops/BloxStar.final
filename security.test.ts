import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call } from "./helpers.ts";
import { closePool, q } from "../lib/db.ts";
import { createOrder, transitionOrder } from "../lib/orders.ts";
import { cardFee } from "../lib/pricing.ts";
import { createSession } from "../lib/session.ts";
import ordersHandler from "../api/public/orders.ts";
import sessionHandler from "../api/public/auth/session.ts";
import sendCodeHandler from "../api/public/auth/send-code.ts";
import transakHandler from "../api/public/transak-widget-url.ts";
import nowpayHandler from "../api/public/nowpayments/create-invoice.ts";

const USER = "player@example.com";
const OTHER = "other@example.com";
const ADMIN = "admin-test@example.com";
let userToken = "";
let otherToken = "";
let adminToken = "";
let PRODUCT = 0;
let PRICE = 0;

let n = 0;
const intent = () => `test-${Date.now()}-${++n}`;

beforeAll(async () => {
  await q("insert into admin_emails (email) values ($1) on conflict do nothing", [ADMIN]);
  const [p] = await q<{ id: string; price: string }>(
    "select id, price from products where stock > 5 order by id limit 1",
  );
  PRODUCT = Number(p!.id);
  PRICE = Number(p!.price);
  userToken = (await createSession(USER, "1.1.1.1")).token;
  otherToken = (await createSession(OTHER, "1.1.1.1")).token;
  adminToken = (await createSession(ADMIN, "1.1.1.1")).token;
});

afterAll(async () => {
  await closePool();
});

const auth = (t: string) => ({ authorization: `Bearer ${t}` });

describe("pricing", () => {
  it("charges the 4.5% card fee with a $3.99 minimum", () => {
    expect(cardFee(10)).toBe(3.99);
    expect(cardFee(88.67)).toBe(3.99);
    expect(cardFee(200)).toBe(9);
    expect(cardFee(1000)).toBe(45);
  });
});

describe("orders", () => {
  it("prices from the database and ignores tampered client money fields", async () => {
    const res = await call(ordersHandler, {
      method: "POST",
      headers: auth(userToken),
      body: {
        action: "create",
        intentId: intent(),
        data: {
          email: USER,
          items: [{ id: PRODUCT, q: 2, p: 0.01 }],
          total: 0.02,
          subtotal: 0.02,
          fee: 0,
          status: "paid",
          paid: true,
          admin: true,
        },
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.data.subtotal).toBeCloseTo(PRICE * 2, 2);
    expect(res.body.data.total).toBeCloseTo(PRICE * 2 + cardFee(PRICE * 2), 2);
    expect(res.body.data.status).toBe("pending_payment");
    expect(res.body.data.paid).toBeUndefined();
    expect(res.body.data.admin).toBeUndefined();
  });

  it("rejects invalid quantities and unknown products", async () => {
    for (const bad of [0, -3, 2.5, 999, "3; drop table orders", null]) {
      const r = await createOrder({
        intentId: intent(),
        email: USER,
        items: [{ id: PRODUCT, q: bad }],
      });
      expect(r.ok).toBe(false);
    }
    const unknown = await createOrder({
      intentId: intent(),
      email: USER,
      items: [{ id: 987654321, q: 1 }],
    });
    expect(unknown.ok).toBe(false);
  });

  it("returns the original order on replay instead of charging twice", async () => {
    const id = intent();
    const a = await createOrder({ intentId: id, email: USER, items: [{ id: PRODUCT, q: 1 }] });
    const b = await createOrder({ intentId: id, email: USER, items: [{ id: PRODUCT, q: 1 }] });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(b.duplicate).toBe(true);
      expect(b.order.code).toBe(a.order.code);
    }
  });

  it("never oversells under concurrency", async () => {
    const [row] = await q<{ id: string }>(
      "insert into products (id, game, name, price, stock) values (999901,'test','Concurrency Item',10,3) " +
        "on conflict (id) do update set stock = 3 returning id",
    );
    const id = Number(row!.id);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        createOrder({ intentId: intent(), email: USER, items: [{ id, q: 1 }] }),
      ),
    );
    const ok = results.filter((r) => r.ok).length;
    const [p] = await q<{ stock: number }>("select stock from products where id = $1", [id]);
    expect(ok).toBe(3);
    expect(p!.stock).toBe(0);
  });

  it("restores stock exactly once on cancellation", async () => {
    await q("update products set stock = 5 where id = 999901");
    const created = await createOrder({
      intentId: intent(),
      email: USER,
      items: [{ id: 999901, q: 2 }],
    });
    expect(created.ok).toBe(true);
    const code = created.ok ? created.order.code : "";
    await transitionOrder(code, "cancelled", ADMIN);
    await transitionOrder(code, "cancelled", ADMIN);
    const [p] = await q<{ stock: number }>("select stock from products where id = 999901");
    expect(p!.stock).toBe(5);
  });
});

describe("authorisation", () => {
  it("does not let a customer mark their own order paid", async () => {
    const created = await createOrder({
      intentId: intent(),
      email: USER,
      items: [{ id: PRODUCT, q: 1 }],
    });
    const code = created.ok ? created.order.code : "";
    const res = await call(ordersHandler, {
      method: "PATCH",
      headers: auth(userToken),
      query: { code: `eq.${code}` },
      body: { status: "paid" },
    });
    expect(res.status).toBe(403);
    const admin = await call(ordersHandler, {
      method: "PATCH",
      headers: auth(adminToken),
      query: { code: `eq.${code}` },
      body: { status: "paid" },
    });
    expect(admin.status).toBe(200);
    expect(admin.body.data.status).toBe("paid");
  });

  it("blocks reading another customer's orders (IDOR)", async () => {
    const created = await createOrder({
      intentId: intent(),
      email: USER,
      items: [{ id: PRODUCT, q: 1 }],
    });
    const code = created.ok ? created.order.code : "";
    const foreign = await call(ordersHandler, {
      method: "GET",
      headers: auth(otherToken),
      query: { code: `eq.${code}` },
    });
    expect(foreign.body).toEqual([]);
    const own = await call(ordersHandler, {
      method: "GET",
      headers: auth(userToken),
      query: { code: `eq.${code}` },
    });
    expect(own.body.length).toBe(1);
  });

  it("returns nothing to anonymous callers and rejects forged sessions", async () => {
    const anon = await call(ordersHandler, { method: "GET" });
    expect(anon.body).toEqual([]);
    const forged = await call(sessionHandler, {
      method: "POST",
      headers: auth("not-a-real-token"),
      body: {},
    });
    expect(forged.status).toBe(401);
  });

  it("reports admin status from the server, not the browser", async () => {
    const asUser = await call(sessionHandler, { method: "POST", headers: auth(userToken) });
    expect(asUser.body).toMatchObject({ ok: true, email: USER, admin: false });
    const asAdmin = await call(sessionHandler, { method: "POST", headers: auth(adminToken) });
    expect(asAdmin.body.admin).toBe(true);
  });
});

describe("transport and providers", () => {
  it("rejects requests from a foreign origin and never sends a wildcard CORS header", async () => {
    const res = await call(sessionHandler, {
      method: "POST",
      headers: { origin: "https://evil.example", ...auth(userToken) },
    });
    expect(res.status).toBe(403);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("keeps the retired payment providers switched off", async () => {
    expect((await call(transakHandler, { method: "POST" })).status).toBe(410);
    expect((await call(nowpayHandler, { method: "POST" })).status).toBe(410);
  });

  it("rate limits repeated code requests for one email", async () => {
    const email = `rate-${Date.now()}@example.com`;
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await call(sendCodeHandler, { method: "POST", body: { email } });
      codes.push(r.status);
    }
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
  });
});
