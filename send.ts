import type { VercelRequest, VercelResponse } from "@vercel/node";
import { body, cors, isEmail, json, normEmail } from "../../../lib/http.ts";
import { sendEmail } from "../../../lib/email.ts";
import { sessionFrom } from "../../../lib/session.ts";
import { record } from "../../../lib/rate.ts";
import { clientIp } from "../../../lib/http.ts";
import { q } from "../../../lib/db.ts";

const ALLOWED_KINDS = new Set([
  "account_welcome",
  "account_verified",
  "order_created",
  "order_status",
  "order_confirmed",
  "order_cancelled",
  "order_invoice",
  "ticket_created",
  "support",
]);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "method_not_allowed" });

  const session = await sessionFrom(req);
  if (!session) return json(res, 401, { ok: false, error: "unauthorized" });

  const b = body(req);
  const to = normEmail(b.to);
  const kind = String(b.kind ?? "support");
  if (!isEmail(to)) return json(res, 400, { ok: false, error: "invalid_recipient" });
  if (!ALLOWED_KINDS.has(kind)) return json(res, 400, { ok: false, error: "invalid_kind" });
  // IDOR: a normal user can only mail their own address
  if (!session.admin && to !== session.email)
    return json(res, 403, { ok: false, error: "forbidden" });

  // 20 mails / hour / account
  const rows = await q<{ c: string }>(
    `select count(*)::text as c from rate_events
      where kind = 'email_send' and key = $1 and created_at > now() - interval '1 hour'`,
    [session.email],
  );
  if (Number(rows[0]?.c ?? 0) >= 20)
    return json(res, 429, { ok: false, error: "email_rate_limited" });
  await record("email_send", session.email);
  await record("email_send_ip", clientIp(req));

  const subject = String(b.subject ?? "BloxStar").slice(0, 200);
  const html = String(b.html ?? "").slice(0, 200_000);
  if (!html) return json(res, 400, { ok: false, error: "empty_body" });

  const sent = await sendEmail({ to, subject, html, kind });
  if (!sent.ok)
    return json(res, 503, {
      ok: false,
      error: sent.blocked ? "email_not_configured" : "email_send_failed",
    });
  return json(res, 200, { ok: true, id: sent.id });
}
