import crypto from "node:crypto";
import { q } from "./db.ts";
import type { VercelRequest } from "@vercel/node";

const SESSION_TTL_HOURS = 24;

function secret(): string {
  const s = process.env["SESSION_SECRET"];
  if (!s || s.length < 16) throw new Error("SESSION_SECRET is not configured");
  return s;
}

export function hashToken(token: string): string {
  return crypto.createHmac("sha256", secret()).update(token).digest("hex");
}

export async function isAdminEmail(email: string): Promise<boolean> {
  const rows = await q<{ n: string }>(
    "select 1 as n from admin_emails where email = $1",
    [email.toLowerCase()],
  );
  return rows.length > 0;
}

export async function createSession(email: string, ip: string) {
  const token = crypto.randomBytes(32).toString("hex");
  const admin = await isAdminEmail(email);
  const rows = await q<{ expires_at: Date }>(
    `insert into sessions (token_hash, email, is_admin, ip, expires_at)
     values ($1,$2,$3,$4, now() + ($5 || ' hours')::interval)
     returning expires_at`,
    [hashToken(token), email.toLowerCase(), admin, ip, String(SESSION_TTL_HOURS)],
  );
  return { token, email: email.toLowerCase(), admin, expiresAt: rows[0]!.expires_at };
}

export type Session = { email: string; admin: boolean };

/** Verifies a bearer token against the sessions table. Expired/revoked = null. */
export async function verifySession(token: string | undefined): Promise<Session | null> {
  if (!token) return null;
  const rows = await q<{ email: string; is_admin: boolean }>(
    `select email, is_admin from sessions
      where token_hash = $1 and revoked = false and expires_at > now()`,
    [hashToken(token)],
  );
  if (!rows.length) return null;
  // admin flag is re-derived server-side: never trust the stored/forged value alone
  const admin = rows[0]!.is_admin && (await isAdminEmail(rows[0]!.email));
  return { email: rows[0]!.email, admin };
}

export function bearer(req: VercelRequest): string | undefined {
  const h = String(req.headers["authorization"] || "");
  const m = /^Bearer\s+([A-Za-z0-9._-]+)$/.exec(h);
  return m ? m[1] : undefined;
}

export async function sessionFrom(req: VercelRequest): Promise<Session | null> {
  return verifySession(bearer(req));
}
