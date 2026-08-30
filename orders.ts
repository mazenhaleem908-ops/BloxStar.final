import type { VercelRequest, VercelResponse } from "@vercel/node";
import { body, cors, json, normEmail } from "../../lib/http.ts";
import { sessionFrom, verifySession } from "../../lib/session.ts";
import { q } from "../../lib/db.ts";
import {
  ADMIN_ONLY_STATUSES,
  createOrder,
  hydrate,
  type OrderStatus,
  transitionOrder,
} from "../../lib/orders.ts";

const STATUSES: OrderStatus[] = [
  "pending_payment",
  "paid",
  "processing",
  "delivered",
  "cancelled",
  "refunded",
];

/** Accepts the PostgREST-style `code=eq.123` filter the storefront already sends. */
function eqParam(req: VercelRequest, name: string): string | null {
  const raw = req.query?.[name];
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== "string") return null;
  const m = /^eq\.(.+)$/.exec(v);
  return m ? decodeURIComponent(m[1]!) : v;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  const session = await sessionFrom(req);

  if (req.method === "GET") {
    if (!session) return json(res, 200, []);
    const code = eqParam(req, "code");
    const limitRaw = Number(Array.isArray(req.query?.limit) ? req.query.limit[0] : req.query?.limit);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 200;
    // IDOR protection: non-admins only ever see their own rows
    const rows = session.admin
      ? await q(
          `select * from orders ${code ? "where code = $2" : ""} order by created_at desc limit $1`,
          code ? [limit, code] : [limit],
        )
      : await q(
          `select * from orders where email = $2 ${code ? "and code = $3" : ""}
            order by created_at desc limit $1`,
          code ? [limit, session.email, code] : [limit, session.email],
        );
    const out = [];
    for (const r of rows) out.push(await hydrate(null, r));
    return json(res, 200, out);
  }

  if (req.method === "POST") {
    const b = body(req);
    const action = String(b.action ?? "create");
    // The storefront may also send its session token in the body.
    const sess = session ?? (typeof b.token === "string" ? await verifySession(b.token) : null);

    if (action === "list") {
      if (!sess?.admin) return json(res, 403, { ok: false, error: "forbidden" });
      const rows = await q("select * from orders order by created_at desc limit 500");
      const orders = [];
      for (const r of rows) orders.push(await hydrate(null, r));
      return json(res, 200, { ok: true, orders });
    }

    if (action === "mine") {
      const codes = (Array.isArray(b.codes) ? b.codes : [])
        .map((c: unknown) => String(c))
        .filter((c: string) => /^\d{4,12}$/.test(c))
        .slice(0, 50);
      if (!codes.length) return json(res, 200, { ok: true, orders: [] });
      // Signed-in customers are scoped to their own rows; signed-out devices get
      // status only — never an email, item list or any other personal detail.
      const rows = sess?.admin
        ? await q("select code, status, total, created_at from orders where code = any($1::text[])", [codes])
        : sess
          ? await q(
              "select code, status, total, created_at from orders where code = any($1::text[]) and email = $2",
              [codes, sess.email],
            )
          : await q("select code, status from orders where code = any($1::text[])", [codes]);
      return json(res, 200, {
        ok: true,
        orders: rows.map((r: any) => ({
          code: r.code,
          status: r.status,
          ...(r.total != null ? { total: Number(r.total) } : {}),
          ...(r.created_at ? { date: r.created_at } : {}),
        })),
      });
    }

    if (action === "confirm" || action === "cancel") {
      if (!sess?.admin) return json(res, 403, { ok: false, error: "forbidden" });
      const code = String(b.code ?? "");
      if (!code) return json(res, 400, { ok: false, error: "missing_code" });
      const result = await transitionOrder(code, action === "confirm" ? "paid" : "cancelled", sess.email);
      if (!result.ok)
        return json(res, result.error === "not_found" ? 404 : 409, {
          ok: false,
          error: result.error === "terminal_status" ? "already_processed" : result.error,
        });
      if (!result.changed) return json(res, 200, { ok: false, error: "already_processed" });
      return json(res, 200, { ok: true, code, status: result.order.status });
    }

    if (action !== "create") return json(res, 400, { ok: false, error: "unknown_action" });

    const data = b.data && typeof b.data === "object" ? b.data : b;
    const email = normEmail(data.email || b.email || sess?.email);
    if (!email) return json(res, 400, { ok: false, error: "missing_email" });
    if (sess && !sess.admin && email !== sess.email)
      return json(res, 403, { ok: false, error: "forbidden" });

    const items = Array.isArray(data.items) ? data.items : [];
    const result = await createOrder({
      code: b.code ?? data.code,
      intentId: b.intentId ?? data.id ?? data.intentId ?? b.code,
      email,
      items,
      robloxUser: data.robloxUser ?? data.user,
      game: data.game,
      data,
    });
    if (!result.ok) return json(res, result.error === "insufficient_stock" ? 409 : 400, result);
    // Replay of the same intent returns the original order — never a second one.
    return json(res, result.duplicate ? 200 : 201, {
      ok: true,
      duplicate: result.duplicate,
      ...result.order,
    });

  }

  if (req.method === "PATCH") {
    if (!session) return json(res, 401, { ok: false, error: "unauthorized" });
    const code = eqParam(req, "code") ?? body(req).code;
    if (!code) return json(res, 400, { ok: false, error: "missing_code" });
    const next = String(body(req).status ?? "") as OrderStatus;
    if (!STATUSES.includes(next)) return json(res, 400, { ok: false, error: "invalid_status" });

    // Payment confirmation and every other money-affecting state is admin-only.
    if (ADMIN_ONLY_STATUSES.includes(next) && !session.admin)
      return json(res, 403, { ok: false, error: "forbidden" });

    if (!session.admin) {
      const own = await q("select 1 from orders where code = $1 and email = $2", [
        code,
        session.email,
      ]);
      if (!own.length) return json(res, 404, { ok: false, error: "not_found" });
    }
    const result = await transitionOrder(String(code), next, session.email);
    if (!result.ok) return json(res, result.error === "not_found" ? 404 : 409, result);
    return json(res, 200, { ok: true, changed: result.changed, ...result.order });
  }

  if (req.method === "DELETE") {
    if (!session?.admin) return json(res, 403, { ok: false, error: "forbidden" });
    const code = eqParam(req, "code");
    if (!code) return json(res, 400, { ok: false, error: "missing_code" });
    await q("delete from orders where code = $1", [code]);
    return json(res, 200, { ok: true });
  }

  return json(res, 405, { ok: false, error: "method_not_allowed" });
}
