import type { VercelRequest, VercelResponse } from "@vercel/node";
import { body, clientIp, cors, isEmail, json, normEmail } from "../../lib/http.ts";
import { q } from "../../lib/db.ts";
import { record } from "../../lib/rate.ts";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "method_not_allowed" });

  const b = body(req);
  const email = normEmail(b.email);
  if (!isEmail(email)) return json(res, 400, { ok: false, error: "invalid_email" });

  const ip = clientIp(req);
  const recent = await q<{ c: string }>(
    `select count(*)::text as c from rate_events
      where kind = 'abandoned_cart' and key = $1 and created_at > now() - interval '1 hour'`,
    [ip],
  );
  if (Number(recent[0]?.c ?? 0) >= 20)
    return json(res, 429, { ok: false, error: "rate_limited" });
  await record("abandoned_cart", ip);

  // item ids/quantities only — no client prices are stored or trusted
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 50).map((i: any) => ({
    id: Number(i?.id) || null,
    q: Math.max(1, Math.min(25, Number(i?.q) || 1)),
  }));
  await q(
    "insert into abandoned_carts (email, items, source_ip) values ($1,$2,$3)",
    [email, JSON.stringify(items), ip],
  );
  return json(res, 201, { ok: true });
}
