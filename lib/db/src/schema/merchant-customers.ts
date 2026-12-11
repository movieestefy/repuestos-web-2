import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { merchantsTable } from "./marketplace";

export const merchantCustomersTable = pgTable("merchant_customers", {
  id: uuid("id").defaultRandom().primaryKey(),
  merchantId: uuid("merchant_id").notNull().references(() => merchantsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  email: text("email").notNull().default(""),
  taxId: text("tax_id").notNull().default(""),
  address: text("address").notNull().default(""),
  notes: text("notes").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  merchantNameIdx: index("merchant_customers_merchant_name_idx").on(table.merchantId, table.name),
  merchantPhoneUnique: uniqueIndex("merchant_customers_merchant_phone_unique")
    .on(table.merchantId, table.phone)
    .where(sql`${table.phone} <> ''`),
}));

export const insertMerchantCustomerSchema = createInsertSchema(merchantCustomersTable).omit({
  id: true,
  merchantId: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertMerchantCustomer = z.infer<typeof insertMerchantCustomerSchema>;
export type MerchantCustomer = typeof merchantCustomersTable.$inferSelect;
