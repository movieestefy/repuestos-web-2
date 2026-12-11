import { check, index, integer, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { merchantsTable, productsTable, usersTable } from "./marketplace";
import { merchantCustomersTable } from "./merchant-customers";
import { merchantInventoryVariantsTable } from "./merchant-inventory";
import { merchantLedgerAccountsTable, merchantLedgerPaymentsTable } from "./merchant-ledger";

export const merchantPosSalesTable = pgTable("merchant_pos_sales", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  saleNumber: text("sale_number").notNull(),
  customerId: uuid("customer_id").references(() => merchantCustomersTable.id, { onDelete: "restrict" }),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull().default(""),
  notes: text("notes").notNull().default(""),
  totalUsd: numeric("total_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  totalBs: numeric("total_bs", { precision: 14, scale: 2, mode: "number" }).notNull(),
  discountUsd: numeric("discount_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  exchangeRate: numeric("exchange_rate", { precision: 14, scale: 4, mode: "number" }).notNull(),
  amountPaidUsd: numeric("amount_paid_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  idempotencyKey: text("idempotency_key"),
  status: text("status").notNull().default("unpaid"),
  ledgerAccountId: uuid("ledger_account_id").references(() => merchantLedgerAccountsTable.id, { onDelete: "set null" }),
  createdBy: text("created_by").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantSaleNumberUnique: uniqueIndex("merchant_pos_sales_number_unique").on(table.merchantId, table.saleNumber),
  merchantCreatedIdx: index("merchant_pos_sales_merchant_created_idx").on(table.merchantId, table.createdAt),
  merchantStatusIdx: index("merchant_pos_sales_merchant_status_idx").on(table.merchantId, table.status),
  merchantIdempotencyUnique: uniqueIndex("merchant_pos_sales_idempotency_unique")
    .on(table.merchantId, table.idempotencyKey)
    .where(sql`${table.idempotencyKey} IS NOT NULL`),
  totalsValid: check(
    "merchant_pos_sales_totals_valid",
    sql`${table.totalUsd} > 0 AND ${table.totalBs} >= 0 AND ${table.discountUsd} >= 0 AND ${table.discountUsd} < ${table.totalUsd} AND ${table.exchangeRate} > 0 AND ${table.amountPaidUsd} >= 0 AND ${table.amountPaidUsd} <= ${table.totalUsd}`,
  ),
  statusValid: check("merchant_pos_sales_status_valid", sql`${table.status} IN ('paid', 'partial', 'unpaid', 'void')`),
}));

export const merchantPosSaleItemsTable = pgTable("merchant_pos_sale_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  saleId: uuid("sale_id").notNull().references(() => merchantPosSalesTable.id, { onDelete: "restrict" }),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => productsTable.id, { onDelete: "restrict" }),
  variantId: uuid("variant_id").references(() => merchantInventoryVariantsTable.id, { onDelete: "restrict" }),
  productName: text("product_name").notNull(),
  sku: text("sku").notNull(),
  quantity: integer("quantity").notNull(),
  unitPriceUsd: numeric("unit_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  baseUnitPriceUsd: numeric("base_unit_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  subtotalUsd: numeric("subtotal_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  costUsd: numeric("cost_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  markupPercent: numeric("markup_percent", { precision: 6, scale: 2, mode: "number" }).notNull(),
}, (table) => ({
  saleItemsIdx: index("merchant_pos_sale_items_sale_idx").on(table.merchantId, table.saleId),
  quantityPositive: check("merchant_pos_sale_items_quantity_positive", sql`${table.quantity} > 0`),
  amountsValid: check(
    "merchant_pos_sale_items_amounts_valid",
    sql`${table.unitPriceUsd} >= 0 AND ${table.baseUnitPriceUsd} >= 0 AND ${table.subtotalUsd} >= 0 AND ${table.costUsd} >= 0 AND ${table.markupPercent} >= 0 AND ${table.markupPercent} <= 500`,
  ),
}));

export const merchantPosPaymentsTable = pgTable("merchant_pos_payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  saleId: uuid("sale_id").notNull().references(() => merchantPosSalesTable.id, { onDelete: "restrict" }),
  amountUsd: numeric("amount_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  amountBs: numeric("amount_bs", { precision: 14, scale: 2, mode: "number" }).notNull(),
  exchangeRate: numeric("exchange_rate", { precision: 14, scale: 4, mode: "number" }).notNull(),
  currency: text("currency").notNull(),
  method: text("method").notNull(),
  note: text("note").notNull().default(""),
  idempotencyKey: text("idempotency_key"),
  createdBy: text("created_by").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  salePaymentsIdx: index("merchant_pos_payments_sale_created_idx").on(table.merchantId, table.saleId, table.createdAt),
  merchantIdempotencyUnique: uniqueIndex("merchant_pos_payments_idempotency_unique")
    .on(table.merchantId, table.idempotencyKey)
    .where(sql`${table.idempotencyKey} IS NOT NULL`),
  paymentAmountValid: check(
    "merchant_pos_payments_amount_valid",
    sql`${table.amountUsd} > 0 AND ${table.amountBs} >= 0 AND ${table.exchangeRate} > 0 AND ${table.currency} IN ('USD', 'Bs')`,
  ),
}));

export const merchantCashbookEntriesTable = pgTable("merchant_cashbook_entries", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  saleId: uuid("sale_id").references(() => merchantPosSalesTable.id, { onDelete: "set null" }),
  posPaymentId: uuid("pos_payment_id").references(() => merchantPosPaymentsTable.id, { onDelete: "set null" }),
  ledgerPaymentId: uuid("ledger_payment_id").references(() => merchantLedgerPaymentsTable.id, { onDelete: "set null" }),
  entryType: text("entry_type").notNull(),
  direction: text("direction").notNull(),
  amountUsd: numeric("amount_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  amountBs: numeric("amount_bs", { precision: 14, scale: 2, mode: "number" }).notNull(),
  exchangeRate: numeric("exchange_rate", { precision: 14, scale: 4, mode: "number" }).notNull(),
  currency: text("currency").notNull(),
  method: text("method").notNull().default("other"),
  note: text("note").notNull().default(""),
  idempotencyKey: text("idempotency_key"),
  createdBy: text("created_by").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantCreatedIdx: index("merchant_cashbook_merchant_created_idx").on(table.merchantId, table.createdAt),
  merchantIdempotencyUnique: uniqueIndex("merchant_cashbook_idempotency_unique")
    .on(table.merchantId, table.idempotencyKey)
    .where(sql`${table.idempotencyKey} IS NOT NULL`),
  cashbookEntryValid: check(
    "merchant_cashbook_entry_valid",
    sql`${table.entryType} IN ('sale_payment', 'ledger_payment', 'expense', 'cash_in', 'cash_out') AND ${table.direction} IN ('in', 'out') AND ${table.amountUsd} > 0 AND ${table.amountBs} >= 0 AND ${table.exchangeRate} > 0 AND ${table.currency} IN ('USD', 'Bs')`,
  ),
}));
