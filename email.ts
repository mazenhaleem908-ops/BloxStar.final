import { q } from "./db.ts";

export const FROM_FULL = "BloxStar <business@bloxistar.com>";
export const REPLY_TO = "business@bloxistar.com";

export type SendResult =
  | { ok: true; id: string | null }
  | { ok: false; error: string; blocked?: boolean };

/**
 * Sends through Resend only. RESEND_API_KEY lives exclusively in the server
 * environment. When it is absent we report `blocked` — we never pretend a mail
 * was delivered.
 */
export async function sendEmail(input: {
  to: string;
  subject: string;
  html: string;
  kind?: string;
}): Promise<SendResult> {
  const key = process.env["RESEND_API_KEY"];
  if (!key) {
    await log(input, "blocked", "RESEND_API_KEY missing");
    return { ok: false, error: "email_not_configured", blocked: true };
  }
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM_FULL,
        reply_to: REPLY_TO,
        to: [input.to],
        subject: input.subject,
        html: input.html,
      }),
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      await log(input, "failed", data?.message || `http_${r.status}`);
      return { ok: false, error: data?.message || `http_${r.status}` };
    }
    await log(input, "sent", null, data?.id ?? null);
    return { ok: true, id: data?.id ?? null };
  } catch (e: any) {
    await log(input, "failed", e?.message || "network_error");
    return { ok: false, error: "send_failed" };
  }
}

async function log(
  input: { to: string; subject: string; kind?: string },
  status: string,
  error: string | null = null,
  providerId: string | null = null,
) {
  try {
    await q(
      `insert into email_log (recipient, subject, kind, provider, provider_id, status, error)
       values ($1,$2,$3,'resend',$4,$5,$6)`,
      [input.to, input.subject, input.kind ?? "generic", providerId, status, error],
    );
  } catch {
    /* logging must never break the request */
  }
}

export function otpEmailHtml(code: string): string {
  return `<div style="font:400 15px/22px Segoe UI,Roboto,Arial,sans-serif;color:#0f1b33">
  <h2 style="color:#1741d6;margin:0 0 12px">Your BloxStar verification code</h2>
  <p>Use the code below to verify your email address. It expires in 10 minutes.</p>
  <div style="font:800 32px/1 Segoe UI,Arial,sans-serif;letter-spacing:.3em;color:#1741d6;
              background:#f0f5ff;border:1px dashed #b9cffb;border-radius:14px;
              padding:18px;text-align:center;margin:16px 0">${code}</div>
  <p style="color:#64748b;font-size:13px">If you didn't request this, you can ignore this email.</p>
</div>`;
}
