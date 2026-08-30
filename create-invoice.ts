import type { VercelRequest, VercelResponse } from "@vercel/node";
import { cors, json } from "../../../lib/http.ts";

/**
 * Retained for API compatibility only. NOWPayments is NOT part of the customer
 * payment flow — MoonPay is the single customer payment provider — so this
 * endpoint fails closed.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (cors(req, res)) return;
  return json(res, 410, {
    ok: false,
    error: "provider_disabled",
    message: "Crypto invoicing is disabled. Payments are handled by MoonPay only.",
  });
}
