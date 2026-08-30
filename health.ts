import type { VercelRequest, VercelResponse } from "@vercel/node";
import { cors, json } from "../lib/http.ts";
import { q } from "../lib/db.ts";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  if (req.method !== "GET") return json(res, 405, { ok: false, error: "method_not_allowed" });
  let db = "down";
  let products = 0;
  try {
    const rows = await q<{ c: string }>("select count(*)::text as c from products");
    products = Number(rows[0]?.c ?? 0);
    db = "up";
  } catch {
    db = "down";
  }
  return json(res, db === "up" ? 200 : 503, {
    ok: db === "up",
    service: "bloxstar-api",
    db,
    products,
    email: process.env["RESEND_API_KEY"] ? "configured" : "missing",
    time: new Date().toISOString(),
  });
}
