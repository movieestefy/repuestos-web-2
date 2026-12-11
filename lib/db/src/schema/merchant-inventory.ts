import { boolean, check, index, integer, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { merchantsTable, productsTable, usersTable } from "./marketplace";

export const merchantInventoryVariantsTable = pgTable("merchant_inventory_variants", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => productsTable.id, { onDelete: "cascade" }),
  sku: text("sku").notNull(),
  brand: text("brand").notNull().default(""),
  measure: text("measure").notNull().default(""),
  side: text("side").notNull().default(""),
  size: text("size").notNull().default(""),
  color: text("color").notNull().default(""),
  condition: text("condition").notNull().default("new"),
  basePriceUsd: numeric("base_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  priceUsd: numeric("price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  markupPercent: numeric("markup_percent", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  stock: integer("stock").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantSkuUnique: uniqueIndex("merchant_inventory_variants_merchant_sku_unique").on(table.merchantId, table.sku),
  productIdx: index("merchant_inventory_variants_product_idx").on(table.merchantId, table.productId, table.isActive),
  pricesNonNegative: check("merchant_inventory_variants_prices_nonnegative", sql`${table.priceUsd} >= 0 AND ${table.basePriceUsd} >= 0`),
  markupRange: check("merchant_inventory_variants_markup_range", sql`${table.markupPercent} >= 0 AND ${table.markupPercent} <= 500`),
  stockRange: check("merchant_inventory_variants_stock_range", sql`${table.stock} >= 0 AND ${table.stock} <= 1000000`),
}));

export const merchantInventoryMovementsTable = pgTable("merchant_inventory_movements", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => productsTable.id, { onDelete: "restrict" }),
  variantId: uuid("variant_id").references(() => merchantInventoryVariantsTable.id, { onDelete: "restrict" }),
  movementType: text("movement_type").notNull(),
  quantityDelta: integer("quantity_delta").notNull(),
  stockBefore: integer("stock_before").notNull(),
  stockAfter: integer("stock_after").notNull(),
  reason: text("reason").notNull(),
  referenceId: uuid("reference_id"),
  createdBy: text("created_by").references(() => usersTable.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantCreatedIdx: index("merchant_inventory_movements_merchant_created_idx").on(table.merchantId, table.createdAt),
  productCreatedIdx: index("merchant_inventory_movements_product_created_idx").on(table.productId, table.createdAt),
  nonZeroDelta: check("merchant_inventory_movements_nonzero_delta", sql`${table.quantityDelta} <> 0`),
  stockNonNegative: check("merchant_inventory_movements_stock_nonnegative", sql`${table.stockBefore} >= 0 AND ${table.stockAfter} >= 0`),
  movementTypeCheck: check("merchant_inventory_movements_type_check", sql`${table.movementType} IN ('opening', 'adjustment', 'sale', 'sale_reversal', 'purchase', 'damage')`),
}));

export const insertMerchantInventoryVariantSchema = createInsertSchema(merchantInventoryVariantsTable).omit({
  id: true,
  merchantId: true,
  priceUsd: true,
  markupPercent: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertMerchantInventoryVariant = z.infer<typeof insertMerchantInventoryVariantSchema>;
export type MerchantInventoryVariant = typeof merchantInventoryVariantsTable.$inferSelect;
export type MerchantInventoryMovement = typeof merchantInventoryMovementsTable.$inferSelect;
