export const CARD_FEE_RATE = 0.045;
export const CARD_FEE_MIN = 3.99;

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** Card fee = max(4.5%, $3.99). */
export function cardFee(subtotal: number): number {
  const s = Math.max(0, Number(subtotal) || 0);
  if (s <= 0) return 0;
  return round2(Math.max(s * CARD_FEE_RATE, CARD_FEE_MIN));
}

export function validQty(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 25) return null;
  return n;
}
