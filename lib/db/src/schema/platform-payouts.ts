import { check, index, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { merchantsTable, usersTable } from "./marketplace";

export const platformPayoutsTable = pgTable("platform_payouts", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "restrict" }),
  amountUsd: numeric("amount_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  amountBs: numeric("amount_bs", { precision: 14, scale: 2, mode: "number" }).notNull(),
  exchangeRate: numeric("exchange_rate", { precision: 14, scale: 4, mode: "number" }).notNull(),
  currency: text("currency").notNull(),
  method: text("method").notNull(),
  reference: text("reference").notNull(),
  note: text("note").notNull().default(""),
  createdBy: text("created_by").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantCreatedIdx: index("platform_payouts_merchant_created_idx").on(table.merchantId, table.createdAt),
  referenceUnique: uniqueIndex("platform_payouts_reference_unique").on(table.merchantId, table.method, table.reference),
  amountValid: check(
    "platform_payouts_amount_valid",
    sql`${table.amountUsd} > 0 AND ${table.amountBs} > 0 AND ${table.exchangeRate} > 0 AND ${table.currency} IN ('USD', 'Bs')`,
  ),
  methodValid: check(
    "platform_payouts_method_valid",
    sql`${table.method} IN ('bank_transfer', 'mobile_payment', 'zelle', 'binance_usdt', 'cash', 'other')`,
  ),
  referenceValid: check(
    "platform_payouts_reference_valid",
    sql`length(trim(${table.reference})) BETWEEN 3 AND 120`,
  ),
}));

export const insertPlatformPayoutSchema = createInsertSchema(platformPayoutsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertPlatformPayout = z.infer<typeof insertPlatformPayoutSchema>;
export type PlatformPayout = typeof platformPayoutsTable.$inferSelect;
