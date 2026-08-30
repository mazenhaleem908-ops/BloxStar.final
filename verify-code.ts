import type { VercelRequest, VercelResponse } from "@vercel/node";
import { body, clientIp, cors, isEmail, json, normEmail } from "../../../lib/http.ts";
import { guardVerifyBurst, record } from "../../../lib/rate.ts";
import { verifyCode } from "../../../lib/otp.ts";
import { createSession } from "../../../lib/session.ts";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "method_not_allowed" });

  const b = body(req);
  const email = normEmail(b.email);
  const ip = clientIp(req);
  if (!isEmail(email)) return json(res, 400, { ok: false, error: "invalid_email" });

  const burst = await guardVerifyBurst(ip);
  if (!burst.ok) return json(res, 429, { ok: false, error: burst.error });
  await record("otp_verify_ip", ip);

  const result = await verifyCode(email, String(b.code ?? ""));
  if (!result.ok) return json(res, 401, { ok: false, error: result.error });

  const session = await createSession(email, ip);
  return json(res, 200, {
    ok: true,
    token: session.token,
    email: session.email,
    admin: session.admin,
    expiresAt: session.expiresAt,
  });
}
