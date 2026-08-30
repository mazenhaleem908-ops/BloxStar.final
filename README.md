# BloxStar — production (Vercel + PostgreSQL)

Standalone, deployable BloxStar storefront. No Lovable runtime, no Supabase,
no browser-side database. The UI, branding, catalogue and MoonPay checkout are
the existing verified storefront; only the backend wiring and security layer
changed.

```
public/index.html                 storefront (built by scripts/build-frontend.mjs)
api/health.ts                     GET  /health
api/public/auth/send-code.ts      POST /api/public/auth/send-code
api/public/auth/verify-code.ts    POST /api/public/auth/verify-code
api/public/auth/session.ts        POST /api/public/auth/session
api/public/email/send.ts          POST /api/public/email/send
api/public/orders.ts              POST | GET | PATCH /api/public/orders
api/public/abandoned-cart.ts      POST /api/public/abandoned-cart
api/public/transak-widget-url.ts  disabled (410)
api/public/nowpayments/…          disabled (410)
lib/                              db, http/CORS, sessions, OTP, rate limits, pricing, email, orders
migrations/001_init.sql           products, admin_emails, otp_codes, rate_events, sessions,
                                  orders, order_items, email_log, abandoned_carts, order_events
data/products.json                341-product catalogue (Adopt Me 162 · MM2 118 · Grow a Garden 61)
```

## Deploy

1. Create the PostgreSQL database (Neon or any Postgres). **Back it up before
   migrating if it already holds production data.**
2. Set the environment variables from `.env.example` in Vercel
   (`DATABASE_URL`, `RESEND_API_KEY`, `SESSION_SECRET`, `BLOXSTAR_API_URL`).
3. `npm install && npm run migrate` — migrations are idempotent and additive;
   they never drop or recreate existing tables.
4. `npm run seed` — upserts the catalogue by product id. Existing rows and their
   live stock are preserved. Add `--reset-stock` only for a fresh database.
5. Deploy to Vercel and point `www.bloxistar.com` at the project.
6. Check `https://www.bloxistar.com/health`.

## Security model

- Prices, subtotals, card fees and totals are computed only from the `products`
  table. `price, total, subtotal, fee, paid, paymentVerified, status, stock,
  admin, role` sent by a browser are discarded.
- Card fee = `max(4.5%, $3.99)`.
- Stock is decremented inside a transaction with `SELECT … FOR UPDATE` in a
  stable id order, and a conditional `stock >= qty` update. Concurrency test:
  10 simultaneous buyers of a 3-stock item produce exactly 3 orders.
- Every order carries a unique `intent_id`; a replayed request returns the
  original order rather than creating or charging a second one.
- Cancellation/refund restores stock exactly once, guarded by `stock_released`.
- OTPs are random 6-digit codes stored only as HMAC hashes, 10-minute expiry,
  one-time use, max 5 attempts, one live code per email.
- Rate limits: 60s resend cooldown, 5/h and 15/day per email, 12/h and 40/day
  per IP, 30 verifications per IP per 10 minutes, 20 outbound emails per account
  per hour, 20 abandoned-cart posts per IP per hour.
- Sessions are opaque tokens stored as HMAC hashes with a 24-hour expiry;
  admin status is resolved server-side from `admin_emails` on every request.
- Customers can only read and act on their own orders; payment/status changes
  are admin-only. All transitions are written to `order_events`.
- Every query is parameterised. The browser holds no database credentials and
  no private keys; `RESEND_API_KEY`, `DATABASE_URL` and `SESSION_SECRET` are
  server-side only.
- CORS is a strict two-origin allowlist; no wildcard is ever sent.

## Payments

MoonPay is the only customer payment provider. The hosted checkout URL is built
with `lockAmount=true`, so the amount cannot be edited by the buyer. Returning
from MoonPay creates a **pending** order — never a paid one. An admin confirms
payment manually, which is the only path to `paid`. Transak and NOWPayments
endpoints are retained for URL compatibility and fail closed with HTTP 410.

## Email

Resend only, sender `BloxStar <business@bloxistar.com>`, reply-to the same
address. Every send is written to `email_log`. If `RESEND_API_KEY` is missing,
the API returns 503 — it never pretends an email was delivered.

## Tests

```
npm test    # requires DATABASE_URL + SESSION_SECRET pointing at a scratch database
```

Covers card-fee maths, server-side pricing with tampered payloads, quantity and
product validation, replay/idempotency, concurrent oversell, exactly-once stock
restore, customer-cannot-self-confirm, cross-customer IDOR, forged sessions,
server-authoritative admin flag, foreign-origin rejection, disabled providers
and OTP rate limiting. 13/13 pass locally against PostgreSQL 17.

## Not verified here

Production deployment, DNS, the live database migration, real Resend delivery
and a real MoonPay charge cannot be exercised from this environment — no
production credentials are present. Run steps 1-6 above, then place one small
real order end to end before opening the store.
