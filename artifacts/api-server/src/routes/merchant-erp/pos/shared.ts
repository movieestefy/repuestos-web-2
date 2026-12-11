import { and, desc, eq } from "drizzle-orm";
import {
  db,
  merchantPosPaymentsTable,
  merchantPosSaleItemsTable,
  merchantPosSalesTable,
} from "@workspace/db";
import type { MerchantScope } from "../shared";
import { roundUsd } from "../shared";

export const MAX_STORED_AMOUNT = 999_999_999_999.99;

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function resolveDateRange(startDate?: string, endDate?: string): {
  startDate: string;
  endDate: string;
  start: Date;
  end: Date;
} | null {
  const end = endDate ?? utcToday();
  const start = startDate ?? `${end.slice(0, 7)}-01`;
  if (!isDateString(start) || !isDateString(end) || start > end) return null;
  const spanDays = (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / 86_400_000;
  if (spanDays > 366) return null;
  return {
    startDate: start,
    endDate: end,
    start: new Date(`${start}T00:00:00.000Z`),
    end: new Date(`${end}T23:59:59.999Z`),
  };
}

export async function loadPosSale(saleId: string, scope: MerchantScope) {
  const [sale] = await db.select().from(merchantPosSalesTable)
    .where(and(
      eq(merchantPosSalesTable.id, saleId),
      eq(merchantPosSalesTable.merchantId, scope.merchantId),
    ))
    .limit(1);
  if (!sale) return null;
  const [items, payments] = await Promise.all([
    db.select().from(merchantPosSaleItemsTable)
      .where(and(
        eq(merchantPosSaleItemsTable.saleId, sale.id),
        eq(merchantPosSaleItemsTable.merchantId, scope.merchantId),
      ))
      .orderBy(merchantPosSaleItemsTable.productName),
    db.select().from(merchantPosPaymentsTable)
      .where(and(
        eq(merchantPosPaymentsTable.saleId, sale.id),
        eq(merchantPosPaymentsTable.merchantId, scope.merchantId),
      ))
      .orderBy(desc(merchantPosPaymentsTable.createdAt)),
  ]);
  return serializePosSale(sale, items, payments);
}

export function serializePosSale(
  sale: typeof merchantPosSalesTable.$inferSelect,
  items: Array<typeof merchantPosSaleItemsTable.$inferSelect>,
  payments: Array<typeof merchantPosPaymentsTable.$inferSelect>,
) {
  return {
    id: sale.id,
    merchantId: sale.merchantId,
    saleNumber: sale.saleNumber,
    customerId: sale.customerId,
    customerName: sale.customerName,
    customerPhone: sale.customerPhone,
    notes: sale.notes,
    totalUsd: Number(sale.totalUsd),
    totalBs: Number(sale.totalBs),
    discountUsd: Number(sale.discountUsd),
    amountPaidUsd: Number(sale.amountPaidUsd),
    balanceUsd: roundUsd(Number(sale.totalUsd) - Number(sale.amountPaidUsd)),
    exchangeRate: Number(sale.exchangeRate),
    status: sale.status as "paid" | "partial" | "unpaid" | "void",
    ledgerAccountId: sale.ledgerAccountId,
    items: items.map((item) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      productName: item.productName,
      sku: item.sku,
      quantity: item.quantity,
      unitPriceUsd: Number(item.unitPriceUsd),
      baseUnitPriceUsd: Number(item.baseUnitPriceUsd),
      subtotalUsd: Number(item.subtotalUsd),
      costUsd: Number(item.costUsd),
      markupPercent: Number(item.markupPercent),
    })),
    payments: payments.map((payment) => ({
      id: payment.id,
      amountUsd: Number(payment.amountUsd),
      amountBs: Number(payment.amountBs),
      exchangeRate: Number(payment.exchangeRate),
      currency: payment.currency as "USD" | "Bs",
      method: payment.method,
      note: payment.note,
      createdAt: payment.createdAt.toISOString(),
    })),
    createdAt: sale.createdAt.toISOString(),
  };
}

export function csvCell(value: string | number): string {
  const text = String(value);
  return `"${text.replaceAll('"', '""')}"`;
}
