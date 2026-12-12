import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const usersTable = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  role: text("role").notNull().default("customer"),
  isMaster: boolean("is_master").notNull().default(false),
  canManagePlatformSettings: boolean("can_manage_platform_settings").notNull().default(false),
  merchantId: uuid("merchant_id"),
  walletBalanceBs: numeric("wallet_balance_bs", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const merchantsTable = pgTable("merchants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull().default("Caracas"),
  isVisible: boolean("is_visible").notNull().default(true),
  businessName: text("business_name"),
  rif: text("rif"),
  contactPhone: text("contact_phone"),
  address: text("address"),
  businessHours: text("business_hours"),
  hasDelivery: boolean("has_delivery").notNull().default(false),
  lowStockThreshold: integer("low_stock_threshold").notNull().default(5),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  lowStockThresholdRange: check(
    "merchants_low_stock_threshold_range",
    sql`${table.lowStockThreshold} >= 0 AND ${table.lowStockThreshold} <= 1000000`,
  ),
}));

export const exchangeRatesTable = pgTable("exchange_rates", {
  id: uuid("id").defaultRandom().primaryKey(),
  value: numeric("value", { precision: 14, scale: 4, mode: "number" }).notNull(),
  currency: text("currency").notNull().default("USD"),
  effectiveDate: date("effective_date", { mode: "string" }).notNull(),
  updatedBy: text("updated_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  effectiveDateUnique: uniqueIndex("exchange_rates_effective_date_unique").on(table.effectiveDate),
}));

export const productsTable = pgTable("products", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull(),
  name: text("name").notNull(),
  sku: text("sku").notNull(),
  category: text("category").notNull(),
  brand: text("brand"),
  compatibleModels: text("compatible_models"),
  location: text("location"),
  description: text("description").notNull().default(""),
  priceUsd: numeric("price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  basePriceUsd: numeric("base_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  markupPercent: numeric("markup_percent", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  stock: integer("stock").notNull().default(0),
  imageUrl: text("image_url"),
  galleryUrls: jsonb("gallery_urls").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  isVisible: boolean("is_visible").notNull().default(true),
  condition: text("condition").notNull().default("new"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantSkuUnique: uniqueIndex("products_merchant_sku_unique").on(table.merchantId, table.sku),
  productsCategoryIsVisibleIdx: index("products_category_is_visible_idx").on(table.category, table.isVisible),
  productsMerchantIdIsVisibleIdx: index("products_merchant_id_is_visible_idx").on(table.merchantId, table.isVisible),
  productsPricesNonNegative: check(
    "products_prices_nonnegative",
    sql`${table.priceUsd} >= 0 AND ${table.basePriceUsd} >= 0`,
  ),
  productsMarkupRange: check(
    "products_markup_percent_range",
    sql`${table.markupPercent} >= 0 AND ${table.markupPercent} <= 500`,
  ),
  productsStockRange: check(
    "products_stock_range",
    sql`${table.stock} >= 0 AND ${table.stock} <= 1000000`,
  ),
}));

export const productVariantsTable = pgTable("product_variants", {
  id: uuid("id").defaultRandom().primaryKey(),
  productId: uuid("product_id").notNull(),
  name: text("name").notNull(),
  sku: text("sku").notNull(),
  basePriceUsd: numeric("base_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  markupPercent: numeric("markup_percent", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  priceUsd: numeric("price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  stock: integer("stock").notNull().default(0),
  imageUrl: text("image_url"),
  galleryUrls: jsonb("gallery_urls").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  isVisible: boolean("is_visible").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  productSkuUnique: uniqueIndex("product_variants_product_sku_unique").on(table.productId, table.sku),
  productIdIdx: index("product_variants_product_id_idx").on(table.productId),
}));

export const pricingRulesTable = pgTable("pricing_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  scope: text("scope").notNull(),
  category: text("category"),
  matchText: text("match_text"),
  productId: uuid("product_id"),
  percentage: numeric("percentage", { precision: 5, scale: 2, mode: "number" }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const pricingRuleEventsTable = pgTable("pricing_rule_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  ruleId: uuid("rule_id").notNull(),
  actorId: text("actor_id").notNull(),
  matchedCount: integer("matched_count").notNull(),
  snapshots: jsonb("snapshots").$type<Array<{
    productId: string;
    entityType: "product" | "variant";
    variantId: string | null;
    before: { basePriceUsd: number; markupPercent: number; priceUsd: number };
    after: { basePriceUsd: number; markupPercent: number; priceUsd: number };
  }>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  ruleIdIdx: index("pricing_rule_events_rule_id_idx").on(table.ruleId),
  createdAtIdx: index("pricing_rule_events_created_at_idx").on(table.createdAt),
}));

export const ordersTable = pgTable("orders", {
  id: uuid("id").defaultRandom().primaryKey(),
  customerId: text("customer_id"),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  status: text("status").notNull().default("pending_payment"),
  totalUsd: numeric("total_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  totalBs: numeric("total_bs", { precision: 14, scale: 2, mode: "number" }).notNull(),
  exchangeRate: numeric("exchange_rate", { precision: 14, scale: 4, mode: "number" }).notNull(),
  deliveryCity: text("delivery_city").notNull().default("Barinas"),
  pickupNotes: text("pickup_notes"),
  idempotencyKey: text("idempotency_key"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  ordersCustomerIdStatusIdx: index("orders_customer_id_status_idx").on(table.customerId, table.status),
  ordersStatusCreatedAtIdx: index("orders_status_created_at_idx").on(table.status, table.createdAt),
  ordersIdempotencyKeyUnique: uniqueIndex("orders_idempotency_key_unique").on(table.idempotencyKey),
}));

export const orderItemsTable = pgTable("order_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").notNull(),
  productId: uuid("product_id").notNull(),
  variantId: uuid("variant_id"),
  merchantId: uuid("merchant_id"),
  productName: text("product_name").notNull(),
  quantity: integer("quantity").notNull(),
  unitPriceUsd: numeric("unit_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  subtotalUsd: numeric("subtotal_usd", { precision: 14, scale: 2, mode: "number" }).notNull(),
  baseUnitPriceUsd: numeric("base_unit_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  markupPercent: numeric("markup_percent", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  merchantSubtotalUsd: numeric("merchant_subtotal_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  basePriceUsd: numeric("base_price_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  surchargeUsd: numeric("surcharge_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  route44ProfitUsd: numeric("route44_profit_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  merchantAmountUsd: numeric("merchant_amount_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
  platformProfitUsd: numeric("platform_profit_usd", { precision: 14, scale: 2, mode: "number" }).notNull().default(0),
}, (table) => ({
  orderItemsMerchantIdIdx: index("order_items_merchant_id_idx").on(table.merchantId),
  orderItemsQuantityPositive: check("order_items_quantity_positive", sql`${table.quantity} > 0`),
  orderItemsFinancialsNonNegative: check(
    "order_items_financials_nonnegative",
    sql`${table.unitPriceUsd} >= 0 AND ${table.subtotalUsd} >= 0 AND ${table.baseUnitPriceUsd} >= 0 AND ${table.merchantSubtotalUsd} >= 0 AND ${table.platformProfitUsd} >= 0`,
  ),
  orderItemsMarkupRange: check(
    "order_items_markup_percent_range",
    sql`${table.markupPercent} >= 0 AND ${table.markupPercent} <= 500`,
  ),
}));

export const priceMarkupRulesTable = pgTable("price_markup_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  scope: text("scope").notNull(),
  matcher: text("matcher").notNull().default(""),
  markupPercent: numeric("markup_percent", { precision: 6, scale: 2, mode: "number" }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  activeRuleTargetUnique: uniqueIndex("price_markup_rules_active_target_unique")
    .on(table.scope, table.matcher)
    .where(sql`${table.isActive} = true`),
  activeRuleLookupIdx: index("price_markup_rules_active_lookup_idx").on(table.isActive, table.scope),
  ruleScopeCheck: check(
    "price_markup_rules_scope_check",
    sql`${table.scope} IN ('global', 'category', 'match')`,
  ),
  ruleMatcherCheck: check(
    "price_markup_rules_matcher_check",
    sql`(${table.scope} = 'global' AND ${table.matcher} = '') OR (${table.scope} <> 'global' AND length(trim(${table.matcher})) BETWEEN 1 AND 120)`,
  ),
  ruleMarkupRange: check(
    "price_markup_rules_markup_range",
    sql`${table.markupPercent} >= 0 AND ${table.markupPercent} <= 500`,
  ),
}));

export const priceMarkupAuditTable = pgTable("price_markup_audits", {
  id: uuid("id").defaultRandom().primaryKey(),
  ruleId: uuid("rule_id").notNull(),
  scope: text("scope").notNull(),
  matcher: text("matcher").notNull().default(""),
  markupPercent: numeric("markup_percent", { precision: 6, scale: 2, mode: "number" }).notNull(),
  affectedProducts: integer("affected_products").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  auditRuleIdx: index("price_markup_audits_rule_id_idx").on(table.ruleId),
  auditCreatedAtIdx: index("price_markup_audits_created_at_idx").on(table.createdAt),
}));

export const paymentsTable = pgTable("payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").notNull(),
  bank: text("bank").notNull(),
  identityNumber: text("identity_number").notNull(),
  reference: text("reference").notNull(),
  phone: text("phone").notNull(),
  amountBs: numeric("amount_bs", { precision: 14, scale: 2, mode: "number" }).notNull(),
  receiptUrl: text("receipt_url"),
  receiptFileId: text("receipt_file_id"),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  referenceUnique: uniqueIndex("payments_reference_unique").on(table.reference),
}));

export const paymentReceiverSettingsTable = pgTable("payment_receiver_settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  bank: text("bank").notNull(),
  phone: text("phone").notNull(),
  identityNumber: text("identity_number").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  qrImageData: text("qr_image_data"),
  qrSha256: text("qr_sha256"),
  allowClipboardCopy: boolean("allow_clipboard_copy").notNull().default(true),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const deliveryLocationsTable = pgTable("delivery_locations", {
  id: uuid("id").defaultRandom().primaryKey(),
  state: text("state").notNull(),
  city: text("city").notNull(),
  isEnabled: boolean("is_enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  stateCityUnique: uniqueIndex("delivery_locations_state_city_unique").on(table.state, table.city),
}));

export const orderRatingsTable = pgTable("order_ratings", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").notNull(),
  targetType: text("target_type").notNull(), // 'merchant' | 'customer'
  fromUserId: text("from_user_id").notNull(),
  toMerchantId: uuid("to_merchant_id"),
  toCustomerId: text("to_customer_id"),
  score: integer("score").notNull(),
  comment: text("comment"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  orderTargetUnique: uniqueIndex("order_ratings_order_target_unique").on(table.orderId, table.targetType),
  merchantIdx: index("order_ratings_merchant_idx").on(table.toMerchantId),
  customerIdx: index("order_ratings_customer_idx").on(table.toCustomerId),
}));

export const partRequestsTable = pgTable("part_requests", {
  id: uuid("id").defaultRandom().primaryKey(),
  customerId: text("customer_id"),
  customerName: text("customer_name").notNull(),
  contactPhone: text("contact_phone").notNull(),
  partDescription: text("part_description").notNull(),
  motorcycleModel: text("motorcycle_model").notNull(),
  status: text("status").notNull().default("pending"), // 'pending' | 'contacted' | 'resolved'
  assignedMerchantId: text("assigned_merchant_id"),
  saleAmountUsd: numeric("sale_amount_usd", { precision: 14, scale: 2, mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  statusCreatedAtIdx: index("part_requests_status_created_at_idx").on(table.status, table.createdAt),
}));

export const mediaUploadsTable = pgTable("media_uploads", {
  id: uuid("id").defaultRandom().primaryKey(),
  objectPath: text("object_path").notNull(),
  merchantId: uuid("merchant_id").notNull(),
  productId: uuid("product_id"),
  variantId: uuid("variant_id"),
  uploadedBy: text("uploaded_by").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  objectPathUnique: uniqueIndex("media_uploads_object_path_unique").on(table.objectPath),
  merchantIdx: index("media_uploads_merchant_idx").on(table.merchantId, table.createdAt),
}));

export const insertUserSchema = createInsertSchema(usersTable).omit({ createdAt: true });
export const insertMerchantSchema = createInsertSchema(merchantsTable).omit({ id: true, createdAt: true });
export const insertExchangeRateSchema = createInsertSchema(exchangeRatesTable).omit({ id: true, createdAt: true });
export const insertProductSchema = createInsertSchema(productsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertProductVariantSchema = createInsertSchema(productVariantsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertOrderSchema = createInsertSchema(ordersTable).omit({ id: true, createdAt: true });
export const insertOrderItemSchema = createInsertSchema(orderItemsTable).omit({ id: true });
export const insertPaymentSchema = createInsertSchema(paymentsTable).omit({ id: true, createdAt: true });
export const insertPaymentReceiverSettingsSchema = createInsertSchema(paymentReceiverSettingsTable).omit({ id: true, updatedAt: true });
export const insertDeliveryLocationSchema = createInsertSchema(deliveryLocationsTable).omit({ id: true, createdAt: true });
export const insertOrderRatingSchema = createInsertSchema(orderRatingsTable).omit({ id: true, createdAt: true });
export const insertPartRequestSchema = createInsertSchema(partRequestsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertPriceMarkupRuleSchema = createInsertSchema(priceMarkupRulesTable).omit({ id: true, createdAt: true });
export const insertPriceMarkupAuditSchema = createInsertSchema(priceMarkupAuditTable).omit({ id: true, createdAt: true });

export const insertMerchantProfileSchema = createInsertSchema(merchantsTable).pick({
  businessName: true,
  rif: true,
  contactPhone: true,
  address: true,
  businessHours: true,
  hasDelivery: true,
  name: true,
  city: true,
});

export type User = typeof usersTable.$inferSelect;
export type Merchant = typeof merchantsTable.$inferSelect;
export type ExchangeRate = typeof exchangeRatesTable.$inferSelect;
export type Product = typeof productsTable.$inferSelect;
export type ProductVariant = typeof productVariantsTable.$inferSelect;
export type PricingRule = typeof pricingRulesTable.$inferSelect;
export type Order = typeof ordersTable.$inferSelect;
export type OrderItem = typeof orderItemsTable.$inferSelect;
export type Payment = typeof paymentsTable.$inferSelect;
export type PaymentReceiverSettings = typeof paymentReceiverSettingsTable.$inferSelect;
export type DeliveryLocation = typeof deliveryLocationsTable.$inferSelect;
export type OrderRating = typeof orderRatingsTable.$inferSelect;
export type PartRequest = typeof partRequestsTable.$inferSelect;
export type PriceMarkupRule = typeof priceMarkupRulesTable.$inferSelect;
export type PriceMarkupAudit = typeof priceMarkupAuditTable.$inferSelect;
export type MediaUpload = typeof mediaUploadsTable.$inferSelect;
export type InsertProduct = z.infer<typeof insertProductSchema>;
export type InsertMerchantProfile = z.infer<typeof insertMerchantProfileSchema>;
export type InsertPartRequest = z.infer<typeof insertPartRequestSchema>;
