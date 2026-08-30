import type { VercelRequest, VercelResponse } from "@vercel/node";
import { body, cors, json } from "../../../lib/http.ts";
import { sessionFrom, verifySession } from "../../../lib/session.ts";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "method_not_allowed" });
  // Accept the bearer header, or the {token} body shape the storefront already sends.
  const bodyToken = body(req).token;
  const session =
    (await sessionFrom(req)) ??
    (typeof bodyToken === "string" ? await verifySession(bodyToken) : null);
  if (!session) return json(res, 401, { ok: false, error: "unauthorized" });
  // admin is decided here, server-side; the browser value is never trusted
  return json(res, 200, { ok: true, email: session.email, admin: session.admin });
}

