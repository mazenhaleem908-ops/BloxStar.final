import { q } from "./db.ts";

export const LIMITS = {
  cooldownSec: 60,
  perHourEmail: 5,
  perDayEmail: 15,
  perHourIp: 12,
  perDayIp: 40,
  otpMaxAttempts: 5,
};

async function count(kind: string, key: string, seconds: number): Promise<number> {
  const rows = await q<{ c: string }>(
    `select count(*)::text as c from rate_events
      where kind = $1 and key = $2 and created_at > now() - ($3 || ' seconds')::interval`,
    [kind, key, String(seconds)],
  );
  return Number(rows[0]?.c ?? 0);
}

export async function record(kind: string, key: string) {
  await q("insert into rate_events (kind, key) values ($1,$2)", [kind, key]);
}

export type Guard = { ok: true } | { ok: false; error: string; retryAfter?: number };

/** Fail-closed OTP send limits: per-email cooldown/hour/day plus per-IP hour/day. */
export async function guardOtpSend(email: string, ip: string): Promise<Guard> {
  if (await count("otp_send", email, LIMITS.cooldownSec))
    return { ok: false, error: "cooldown", retryAfter: LIMITS.cooldownSec };
  if ((await count("otp_send", email, 3600)) >= LIMITS.perHourEmail)
    return { ok: false, error: "hourly_limit", retryAfter: 3600 };
  if ((await count("otp_send", email, 86400)) >= LIMITS.perDayEmail)
    return { ok: false, error: "daily_limit", retryAfter: 86400 };
  if ((await count("otp_send_ip", ip, 3600)) >= LIMITS.perHourIp)
    return { ok: false, error: "ip_hourly_limit", retryAfter: 3600 };
  if ((await count("otp_send_ip", ip, 86400)) >= LIMITS.perDayIp)
    return { ok: false, error: "ip_daily_limit", retryAfter: 86400 };
  return { ok: true };
}

export async function guardVerifyBurst(ip: string): Promise<Guard> {
  if ((await count("otp_verify_ip", ip, 600)) >= 30)
    return { ok: false, error: "too_many_attempts", retryAfter: 600 };
  return { ok: true };
}
