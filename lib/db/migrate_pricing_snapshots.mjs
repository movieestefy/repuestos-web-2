import "dotenv/config";
import pg from "pg";

const { Pool } = pg;
const dbUrl = process.env.DATABASE_URL;

if (!dbUrl) {
  throw new Error("DATABASE_URL is required to backfill existing pricing snapshots.");
}

const isSslConnection =
  dbUrl.includes("supabase.co") ||
  dbUrl.includes("pooler.supabase.com") ||
  dbUrl.includes("sslmode=require") ||
  dbUrl.includes("ssl=true") ||
  process.env.NODE_ENV === "production";
const connectionString = isSslConnection ? dbUrl.split("?")[0] : dbUrl;
const pool = new Pool({
  connectionString,
  ssl: isSslConnection ? { rejectUnauthorized: false } : undefined,
});

try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      UPDATE products
      SET base_price_usd = price_usd, markup_percent = 0
      WHERE base_price_usd = 0 AND price_usd > 0
    `);
    await client.query(`
      UPDATE order_items
      SET
        base_unit_price_usd = unit_price_usd,
        markup_percent = 0,
        merchant_subtotal_usd = unit_price_usd * quantity,
        platform_profit_usd = 0
      WHERE base_unit_price_usd = 0 AND unit_price_usd > 0
    `);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
