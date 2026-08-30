import type { VercelRequest, VercelResponse } from "@vercel/node";

export const ALLOWED_ORIGINS = [
  "https://www.bloxistar.com",
  "https://bloxistar.com",
];

/** Applies a strict origin allow-list. Never uses `*`. */
export function cors(req: VercelRequest, res: VercelResponse): boolean {
  const origin = String(req.headers["origin"] || "");
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Prefer, apikey, Idempotency-Key",
  );
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    // Cross-origin preflight from a non-allowed origin gets no ACAO header.
    res.status(204).end();
    return true;
  }
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    res.status(403).json({ ok: false, error: "origin_not_allowed" });
    return true;
  }
  return false;
}

export function json(res: VercelResponse, status: number, body: unknown) {
  res.status(status).setHeader("Content-Type", "application/json");
  res.send(JSON.stringify(body));
}

export function body(req: VercelRequest): Record<string, any> {
  const b = req.body;
  if (!b) return {};
  if (typeof b === "string") {
    try {
      return JSON.parse(b);
    } catch {
      return {};
    }
  }
  return b as Record<string, any>;
}

export function clientIp(req: VercelRequest): string {
  const fwd = String(req.headers["x-forwarded-for"] || "");
  return (fwd.split(",")[0] || req.socket?.remoteAddress || "0.0.0.0").trim();
}

export function normEmail(v: unknown): string {
  return String(v ?? "").trim().toLowerCase();
}

export function isEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254;
}
