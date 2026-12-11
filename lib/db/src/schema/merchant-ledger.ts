import { check, date, index, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { merchantsTable } from "./marketplace";
import { merchantCustomersTable } from "./merchant-customers";
import { merchantSuppliersTable } from "./merchant-suppliers";
import { usersTable } from "./marketplace";

export const merchantLedgerAccountsTable = pgTable("merchant_ledger_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  accountType: text("account_type").notNull(),
  customerId: uuid("customer_id").references(() => merchantCustomersTable.id, { onDelete: "restrict" }),
  supplierId: uuid("supplier_id").references(() => merchantSuppliersTable.id, { onDelete: "restrict" }),
  description: text("description").notNull(),
  idempotencyKey: text("idempotency_key"),
  totalUsd: numeric("total_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  paidUsd: numeric("paid_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  dueDate: date("due_date", { mode: "string" }),
  status: text("status").notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantTypeStatusIdx: index("merchant_ledger_accounts_merchant_type_status_idx").on(table.merchantId, table.accountType, table.status),
  merchantIdempotencyUnique: uniqueIndex("merchant_ledger_accounts_idempotency_unique")
    .on(table.merchantId, table.idempotencyKey)
    .where(sql`${table.idempotencyKey} IS NOT NULL`),
  customerIdx: index("merchant_ledger_accounts_customer_idx").on(table.merchantId, table.customerId),
  supplierIdx: index("merchant_ledger_accounts_supplier_idx").on(table.merchantId, table.supplierId),
  directionCheck: check(
    "merchant_ledger_accounts_direction_check",
    sql`(${table.accountType} = 'receivable' AND ${table.customerId} IS NOT NULL AND ${table.supplierId} IS NULL) OR (${table.accountType} = 'payable' AND ${table.supplierId} IS NOT NULL AND ${table.customerId} IS NULL)`,
  ),
  totalPositive: check("merchant_ledger_accounts_total_positive", sql`${table.totalUsd} > 0 AND ${table.paidUsd} >= 0 AND ${table.paidUsd} <= ${table.totalUsd}`),
  statusCheck: check("merchant_ledger_accounts_status_check", sql`${table.status} IN ('open', 'paid')`),
}));

export const merchantLedgerPaymentsTable = pgTable("merchant_ledger_payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => merchantLedgerAccountsTable.id, { onDelete: "restrict" }),
  amountUsd: numeric("amount_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  amountBs: numeric("amount_bs", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  exchangeRate: numeric("exchange_rate", { precision: 14, scale: 4, mode: "number" }).notNull().default(1),
  method: text("method").notNull().default("other"),
  note: text("note").notNull().default(""),
  idempotencyKey: text("idempotency_key"),
  createdBy: text("created_by").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  accountCreatedIdx: index("merchant_ledger_payments_account_created_idx").on(table.merchantId, table.accountId, table.createdAt),
  merchantIdempotencyUnique: uniqueIndex("merchant_ledger_payments_idempotency_unique")
    .on(table.merchantId, table.idempotencyKey)
    .where(sql`${table.idempotencyKey} IS NOT NULL`),
  amountPositive: check("merchant_ledger_payments_amount_positive", sql`${table.amountUsd} > 0 AND ${table.amountBs} >= 0 AND ${table.exchangeRate} > 0`),
}));

export const insertMerchantLedgerAccountSchema = createInsertSchema(merchantLedgerAccountsTable).omit({
  id: true,
  merchantId: true,
  paidUsd: true,
  status: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertMerchantLedgerAccount = z.infer<typeof insertMerchantLedgerAccountSchema>;
export type MerchantLedgerAccount = typeof merchantLedgerAccountsTable.$inferSelect;
export type MerchantLedgerPayment = typeof merchantLedgerPaymentsTable.$inferSelect;
