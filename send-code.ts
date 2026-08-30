import type { VercelRequest, VercelResponse } from "@vercel/node";
import { body, clientIp, cors, isEmail, json, normEmail } from "../../../lib/http.ts";
import { guardOtpSend, record } from "../../../lib/rate.ts";
import { issueCode } from "../../../lib/otp.ts";
import { otpEmailHtml, sendEmail } from "../../../lib/email.ts";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "method_not_allowed" });

  const email = normEmail(body(req).email);
  const ip = clientIp(req);
  if (!isEmail(email)) return json(res, 400, { ok: false, error: "invalid_email" });

  const guard = await guardOtpSend(email, ip);
  if (!guard.ok)
    return json(res, 429, { ok: false, error: guard.error, retryAfter: guard.retryAfter });

  await record("otp_send", email);
  await record("otp_send_ip", ip);

  const code = await issueCode(email);
  const sent = await sendEmail({
    to: email,
    subject: "Your BloxStar verification code",
    html: otpEmailHtml(code),
    kind: "account_verify",
  });

  if (!sent.ok) {
    // fail closed and honest: no fake "delivered" response
    return json(res, 503, {
      ok: false,
      error: sent.blocked ? "email_not_configured" : "email_send_failed",
    });
  }
  return json(res, 200, { ok: true });
}
