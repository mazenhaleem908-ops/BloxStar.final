/**
 * Seeds/updates the catalogue and admin accounts.
 * Products are upserted by id, so the existing production catalogue and its
 * live stock are preserved — nothing is duplicated or deleted.
 * Pass --reset-stock to also restore the seed stock levels.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, q } from "../lib/db.ts";

const here = dirname(fileURLToPath(import.meta.url));
const products = JSON.parse(
  readFileSync(join(here, "..", "data", "products.json"), "utf8"),
) as Array<{
  id: number;
  game: string;
  name: string;
  price: number;
  tier: string | null;
  category: string | null;
  image: string | null;
  available: boolean;
  stock: number;
  on_sale: boolean;
}>;

const ADMIN_EMAILS = [
  "mazenhaleem908@gmail.com",
  "kareemahmedhalim@gmail.com",
  "sagedhalim9@gmail.com",
];

async function main() {
  const resetStock = process.argv.includes("--reset-stock");
  for (const p of products) {
    await q(
      `insert into products (id, game, name, price, tier, category, image, available, on_sale, stock)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (id) do update set
         game = excluded.game,
         name = excluded.name,
         price = excluded.price,
         tier = excluded.tier,
         category = excluded.category,
         image = excluded.image,
         available = excluded.available,
         on_sale = excluded.on_sale,
         stock = case when $11 then excluded.stock else products.stock end,
         updated_at = now()`,
      [
        p.id,
        p.game,
        p.name,
        p.price,
        p.tier,
        p.category,
        p.image,
        p.available,
        p.on_sale,
        p.stock,
        resetStock,
      ],
    );
  }
  for (const email of ADMIN_EMAILS) {
    await q("insert into admin_emails (email) values ($1) on conflict do nothing", [email]);
  }
  const rows = await q<{ c: string }>("select count(*)::text as c from products");
  const c = rows[0]?.c ?? "0";
  console.log(`catalogue rows: ${c} (seed file: ${products.length})`);
  await closePool();
}

main().catch(async (e) => {
  console.error(e);
  await closePool();
  process.exit(1);
});
