import { count, eq, ilike, or, sql } from "drizzle-orm";
import {
  db,
  deliveryLocationsTable,
  exchangeRatesTable,
  merchantsTable,
  paymentReceiverSettingsTable,
  productsTable,
  usersTable,
} from "@workspace/db";
import { LEGACY_ADMIN_EMAIL, SUPER_ADMIN_EMAIL, SUPER_ADMIN_ROLE } from "../routes/auth";

const today = () => new Date().toISOString().slice(0, 10);

export async function ensureMarketplaceSeed() {
  try {
    await db.execute(sql`
      ALTER TABLE "part_requests" ADD COLUMN IF NOT EXISTS "assigned_merchant_id" text;
      ALTER TABLE "part_requests" ADD COLUMN IF NOT EXISTS "sale_amount_usd" numeric(14, 2);
      ALTER TABLE "part_requests" ADD COLUMN IF NOT EXISTS "customer_id" text;
      ALTER TABLE "part_requests" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now();
      ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "brand" text;
      ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "compatible_models" text;
      ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "location" text;
      ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "idempotency_key" text;
      ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
      ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "merchant_id" uuid;
      ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "receipt_file_id" text;
    `);
  } catch (err) {
    // Non-fatal if table doesn't exist yet or columns already exist
    console.warn("Notice: schema migration check:", err);
  }

  const previouslyElevatedUsers = await db
    .select()
    .from(usersTable)
    .where(or(
      eq(usersTable.isMaster, true),
      eq(usersTable.role, SUPER_ADMIN_ROLE),
      ilike(usersTable.email, LEGACY_ADMIN_EMAIL),
    ));

  for (const user of previouslyElevatedUsers) {
    const normalizedEmail = user.email.trim().toLowerCase();
    const isLegacyAdmin = normalizedEmail === LEGACY_ADMIN_EMAIL;
    const isTargetIdentity = normalizedEmail === SUPER_ADMIN_EMAIL;
    if (isLegacyAdmin || (!isTargetIdentity && (user.isMaster || user.role === SUPER_ADMIN_ROLE))) {
      await db
        .update(usersTable)
        .set({
          role: user.role === "merchant" && !isLegacyAdmin ? "merchant" : "customer",
          isMaster: false,
        })
        .where(eq(usersTable.id, user.id));
    }
  }

  const [merchantCount] = await db.select({ value: count() }).from(merchantsTable);
  if (Number(merchantCount?.value ?? 0) === 0) {
    const [merchant] = await db.insert(merchantsTable).values({
      name: "Autopartes Caracas",
      city: "Caracas",
      isVisible: true,
    }).returning();
    await db.insert(productsTable).values([
      {
        merchantId: merchant.id,
        name: "Kit de pastillas de freno delantero",
        sku: "BRK-2048",
        category: "Frenos",
        description: "Juego cerámico de alta duración para uso urbano.",
        priceUsd: 42,
        basePriceUsd: 42,
        markupPercent: 0,
        stock: 12,
        imageUrl: null,
        isVisible: true,
        condition: "new",
      },
      {
        merchantId: merchant.id,
        name: "Filtro de aceite premium",
        sku: "FIL-1170",
        category: "Mantenimiento",
        description: "Filtro de aceite con sello reforzado y mayor capacidad.",
        priceUsd: 8.5,
        basePriceUsd: 8.5,
        markupPercent: 0,
        stock: 31,
        imageUrl: null,
        isVisible: true,
        condition: "new",
      },
      {
        merchantId: merchant.id,
        name: "Batería 12V 700 CCA",
        sku: "BAT-700C",
        category: "Eléctrico",
        description: "Batería sellada para arranque confiable en cualquier clima.",
        priceUsd: 96,
        basePriceUsd: 96,
        markupPercent: 0,
        stock: 6,
        imageUrl: null,
        isVisible: true,
        condition: "new",
      },
    ]);
  }
  const [rate] = await db.select().from(exchangeRatesTable)
    .where(eq(exchangeRatesTable.effectiveDate, today())).limit(1);
  if (!rate) {
    await db.insert(exchangeRatesTable).values({
      value: 145.25,
      currency: "USD",
      effectiveDate: today(),
      updatedBy: null,
    });
  }

  const [receiver] = await db.select().from(paymentReceiverSettingsTable).where(eq(paymentReceiverSettingsTable.isActive, true)).limit(1);
  if (!receiver) {
    await db.insert(paymentReceiverSettingsTable).values({
      bank: "Configurar en Ajustes",
      phone: "Por configurar",
      identityNumber: "Por configurar",
      isActive: true,
    });
  }

  const [barinas] = await db.select().from(deliveryLocationsTable)
    .where(eq(deliveryLocationsTable.city, "Barinas")).limit(1);
  if (!barinas) {
    await db.insert(deliveryLocationsTable).values({
      state: "Barinas",
      city: "Barinas",
      isEnabled: true,
    });
  }
}