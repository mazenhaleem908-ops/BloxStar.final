import crypto from "node:crypto";
import { q } from "./db.ts";
import { LIMITS } from "./rate.ts";

const OTP_TTL_MINUTES = 10;

function pepper(): string {
  const s = process.env["SESSION_SECRET"];
  if (!s) throw new Error("SESSION_SECRET is not configured");
  return s;
}

/** Codes are never stored in clear text. */
export function hashCode(email: string, code: string): string {
  return crypto
    .createHmac("sha256", pepper())
    .update(`${email.toLowerCase()}|${code}`)
    .digest("hex");
}

export function newCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

export async function issueCode(email: string): Promise<string> {
  const code = newCode();
  // one live code per email
  await q("update otp_codes set consumed = true where email = $1 and consumed = false", [
    email.toLowerCase(),
  ]);
  await q(
    `insert into otp_codes (email, code_hash, expires_at)
     values ($1,$2, now() + ($3 || ' minutes')::interval)`,
    [email.toLowerCase(), hashCode(email, code), String(OTP_TTL_MINUTES)],
  );
  return code;
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; error: "invalid" | "expired" | "used" | "locked" };

export async function verifyCode(email: string, code: string): Promise<VerifyResult> {
  const mail = email.toLowerCase();
  const clean = String(code ?? "").replace(/\D/g, "");
  const rows = await q<{
    id: string;
    code_hash: string;
    attempts: number;
    consumed: boolean;
    expired: boolean;
  }>(
    `select id, code_hash, attempts, consumed, (expires_at <= now()) as expired
       from otp_codes where email = $1 order by created_at desc limit 1`,
    [mail],
  );
  const row = rows[0];
  if (!row) return { ok: false, error: "invalid" };
  if (row.consumed) return { ok: false, error: "used" };
  if (row.expired) return { ok: false, error: "expired" };
  if (row.attempts >= LIMITS.otpMaxAttempts) return { ok: false, error: "locked" };

  const expected = Buffer.from(row.code_hash, "hex");
  const got = Buffer.from(hashCode(mail, clean), "hex");
  const match = expected.length === got.length && crypto.timingSafeEqual(expected, got);

  if (!match) {
    await q("update otp_codes set attempts = attempts + 1 where id = $1", [row.id]);
    const locked = row.attempts + 1 >= LIMITS.otpMaxAttempts;
    return { ok: false, error: locked ? "locked" : "invalid" };
  }
  // one-time use
  const used = await q(
    "update otp_codes set consumed = true where id = $1 and consumed = false returning id",
    [row.id],
  );
  if (!used.length) return { ok: false, error: "used" };
  return { ok: true };
}
