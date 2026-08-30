import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, q } from "../lib/db.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "..", "migrations");

async function main() {
  await q(
    "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const applied = new Set(
    (await q<{ name: string }>("select name from schema_migrations")).map((r) => r.name),
  );
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (applied.has(file)) {
      console.log(`skip   ${file}`);
      continue;
    }
    console.log(`apply  ${file}`);
    await q(readFileSync(join(dir, file), "utf8"));
    await q("insert into schema_migrations (name) values ($1)", [file]);
  }
  console.log("migrations complete");
  await closePool();
}

main().catch(async (e) => {
  console.error(e);
  await closePool();
  process.exit(1);
});
