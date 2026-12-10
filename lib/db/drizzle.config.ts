import "dotenv/config";
import { defineConfig } from "drizzle-kit";

const dbUrl = process.env.DATABASE_URL || "";
const isSupabaseOrSsl =
  dbUrl.includes("supabase.co") ||
  dbUrl.includes("pooler.supabase.com") ||
  dbUrl.includes("sslmode=require") ||
  dbUrl.includes("ssl=true") ||
  process.env.NODE_ENV === "production";

export default defineConfig({
  schema: "./src/schema/*",
  dialect: "postgresql",
  dbCredentials: {
    url: isSupabaseOrSsl ? dbUrl.split("?")[0] : dbUrl,
    ssl: isSupabaseOrSsl ? { rejectUnauthorized: false } : undefined,
  },
});
