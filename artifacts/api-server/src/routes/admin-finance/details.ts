import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import {
  db,
  merchantPosPaymentsTable,
  merchantPosSaleItemsTable,
  merchantPosSalesTable,
  merchantsTable,
  orderItemsTable,
  ordersTable,
  partRequestsTable,
  paymentsTable,
  platformPayoutsTable,
  productsTable,
  usersTable,
} from "@workspace/db";
import { roundMoney, settledOrderStatuses } from "./shared";

type FinanceBreakdownInput = {
  startAt: Date;
  endExclusive: Date;
  merchantId?: string;
  category?: string;
  currentRate: number;
};

const numeric = (value: number | string | null | undefined) => Number(value ?? 0);
const methodLabels: Record<string, string> = {
  cash_usd: "Efectivo USD",
  cash_bs: "Efectivo Bs",
  mobile_payment: "Pago móvil",
  bank_transfer: "Transferencia bancaria",
  zelle: "Zelle",
  binance_usdt: "Binance / USDT",
  pos: "Punto de venta",
  other: "Otro",
  bank_transfer_payout: "Pago a comerciante · transferencia",
  mobile_payment_payout: "Pago a comerciante · pago móvil",
  zelle_payout: "Pago a comerciante · Zelle",
  binance_usdt_payout: "Pago a comerciante · Binance / USDT",
  cash_payout: "Pago a comerciante · efectivo",
  other_payout: "Pago a comerciante · otro",
};

function safeRequestLabel(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[correo oculto]")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, "[teléfono oculto]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100) || "Solicitud sin descripción";
}

export async function loadFinanceBreakdowns(input: FinanceBreakdownInput) {
  const itemFilters = [
    inArray(ordersTable.status, [...settledOrderStatuses]),
    gte(ordersTable.createdAt, input.startAt),
    lt(ordersTable.createdAt, input.endExclusive),
    isNotNull(orderItemsTable.merchantId),
    ...(input.merchantId ? [eq(orderItemsTable.merchantId, input.merchantId)] : []),
    ...(input.category ? [eq(productsTable.category, input.category)] : []),
  ];
  const productFilters = [
    ...(input.merchantId ? [eq(productsTable.merchantId, input.merchantId)] : []),
    ...(input.category ? [eq(productsTable.category, input.category)] : []),
  ];
  const posFilters = [
    sql`${merchantPosSalesTable.status} <> 'void'`,
    gte(merchantPosSalesTable.createdAt, input.startAt),
    lt(merchantPosSalesTable.createdAt, input.endExclusive),
    ...(input.merchantId ? [eq(merchantPosSalesTable.merchantId, input.merchantId)] : []),
    ...(input.category ? [eq(productsTable.category, input.category)] : []),
  ];
  const [categoryRows, webProducts, posProducts, requestRows, requestCountRows,
    activeCustomerRows, newCustomerRows, webPayments, posPayments, payoutMethods] = await Promise.all([
    db.select({ category: productsTable.category }).from(productsTable)
      .where(input.merchantId ? eq(productsTable.merchantId, input.merchantId) : sql`true`)
      .groupBy(productsTable.category).orderBy(asc(productsTable.category)),
    db.select({
      productId: orderItemsTable.productId,
      productName: orderItemsTable.productName,
      merchantName: sql<string>`coalesce(${merchantsTable.businessName}, ${merchantsTable.name})`,
      category: productsTable.category,
      quantity: sql<number>`coalesce(sum(${orderItemsTable.quantity}), 0)::int`,
      revenueUsd: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd}), 0)`,
      revenueBs: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd} * ${ordersTable.exchangeRate}), 0)`,
    }).from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
      .innerJoin(merchantsTable, eq(orderItemsTable.merchantId, merchantsTable.id))
      .where(and(...itemFilters))
      .groupBy(orderItemsTable.productId, orderItemsTable.productName, merchantsTable.businessName, merchantsTable.name, productsTable.category)
      .orderBy(desc(sql`sum(${orderItemsTable.quantity})`))
      .limit(50),
    db.select({
      productId: merchantPosSaleItemsTable.productId,
      productName: merchantPosSaleItemsTable.productName,
      merchantName: sql<string>`coalesce(${merchantsTable.businessName}, ${merchantsTable.name})`,
      category: productsTable.category,
      quantity: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.quantity}), 0)::int`,
      revenueUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd}), 0)`,
      revenueBs: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd} * ${merchantPosSalesTable.exchangeRate}), 0)`,
    }).from(merchantPosSaleItemsTable)
      .innerJoin(merchantPosSalesTable, eq(merchantPosSaleItemsTable.saleId, merchantPosSalesTable.id))
      .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
      .innerJoin(merchantsTable, eq(merchantPosSaleItemsTable.merchantId, merchantsTable.id))
      .where(and(...posFilters))
      .groupBy(merchantPosSaleItemsTable.productId, merchantPosSaleItemsTable.productName, merchantsTable.businessName, merchantsTable.name, productsTable.category)
      .orderBy(desc(sql`sum(${merchantPosSaleItemsTable.quantity})`))
      .limit(50),
    db.select({
      item: partRequestsTable.partDescription,
      requestCount: sql<number>`count(*)::int`,
      openCount: sql<number>`count(*) filter (where ${partRequestsTable.status} in ('pending', 'contacted'))::int`,
      resolvedCount: sql<number>`count(*) filter (where ${partRequestsTable.status} = 'resolved')::int`,
    }).from(partRequestsTable)
      .where(and(
        gte(partRequestsTable.createdAt, input.startAt),
        lt(partRequestsTable.createdAt, input.endExclusive),
        ...(input.merchantId ? [eq(partRequestsTable.assignedMerchantId, input.merchantId)] : []),
      ))
      .groupBy(partRequestsTable.partDescription)
      .orderBy(desc(sql`count(*)`))
      .limit(10),
    db.select({
      partRequests: sql<number>`count(*)::int`,
      openPartRequests: sql<number>`count(*) filter (where ${partRequestsTable.status} in ('pending', 'contacted'))::int`,
      resolvedPartRequests: sql<number>`count(*) filter (where ${partRequestsTable.status} = 'resolved')::int`,
    }).from(partRequestsTable)
      .where(and(
        gte(partRequestsTable.createdAt, input.startAt),
        lt(partRequestsTable.createdAt, input.endExclusive),
        ...(input.merchantId ? [eq(partRequestsTable.assignedMerchantId, input.merchantId)] : []),
      )),
    db.select({
      customerId: ordersTable.customerId,
      orderCount: sql<number>`count(distinct ${ordersTable.id})::int`,
    }).from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
      .where(and(...itemFilters, isNotNull(ordersTable.customerId)))
      .groupBy(ordersTable.customerId),
    db.select({ value: sql<number>`count(*)::int` }).from(usersTable)
      .where(and(
        eq(usersTable.role, "customer"),
        gte(usersTable.createdAt, input.startAt),
        lt(usersTable.createdAt, input.endExclusive),
      )),
    loadWebPaymentMethods(input),
    loadPosPaymentMethods(input),
    input.category ? Promise.resolve([]) : db.select({
      method: platformPayoutsTable.method,
      transactionCount: sql<number>`count(*)::int`,
      amountUsd: sql<number>`coalesce(sum(${platformPayoutsTable.amountUsd}), 0)`,
      amountBs: sql<number>`coalesce(sum(${platformPayoutsTable.amountBs}), 0)`,
    }).from(platformPayoutsTable)
      .where(and(
        gte(platformPayoutsTable.createdAt, input.startAt),
        lt(platformPayoutsTable.createdAt, input.endExclusive),
        ...(input.merchantId ? [eq(platformPayoutsTable.merchantId, input.merchantId)] : []),
      ))
      .groupBy(platformPayoutsTable.method),
  ]);

  const products = new Map<string, {
    productId: string; productName: string; merchantName: string; category: string;
    quantity: number; webQuantity: number; counterQuantity: number;
    webRevenueUsd: number; webRevenueBs: number; counterRevenueUsd: number; counterRevenueBs: number;
  }>();
  for (const row of webProducts) {
    const key = `${row.productId}:${row.merchantName}`;
    const existing = products.get(key) ?? {
      productId: row.productId, productName: row.productName, merchantName: row.merchantName, category: row.category,
      quantity: 0, webQuantity: 0, counterQuantity: 0, webRevenueUsd: 0, webRevenueBs: 0, counterRevenueUsd: 0, counterRevenueBs: 0,
    };
    existing.webQuantity += numeric(row.quantity);
    existing.quantity += numeric(row.quantity);
    existing.webRevenueUsd += numeric(row.revenueUsd);
    existing.webRevenueBs += numeric(row.revenueBs);
    products.set(key, existing);
  }
  for (const row of posProducts) {
    const key = `${row.productId}:${row.merchantName}`;
    const existing = products.get(key) ?? {
      productId: row.productId, productName: row.productName, merchantName: row.merchantName, category: row.category,
      quantity: 0, webQuantity: 0, counterQuantity: 0, webRevenueUsd: 0, webRevenueBs: 0, counterRevenueUsd: 0, counterRevenueBs: 0,
    };
    existing.counterQuantity += numeric(row.quantity);
    existing.quantity += numeric(row.quantity);
    existing.counterRevenueUsd += numeric(row.revenueUsd);
    existing.counterRevenueBs += numeric(row.revenueBs);
    products.set(key, existing);
  }
  const topProducts = [...products.values()]
    .sort((a, b) => b.quantity - a.quantity || a.productName.localeCompare(b.productName))
    .slice(0, 10)
    .map((row) => ({
      ...row,
      webRevenueUsd: roundMoney(row.webRevenueUsd),
      webRevenueBs: roundMoney(row.webRevenueBs),
      counterRevenueUsd: roundMoney(row.counterRevenueUsd),
      counterRevenueBs: roundMoney(row.counterRevenueBs),
    }));

  const activeCustomers = activeCustomerRows.length;
  const returningCustomers = activeCustomerRows.filter((row) => numeric(row.orderCount) > 1).length;
  const paymentMethods = [
    ...webPayments,
    ...posPayments,
    ...payoutMethods.map((row) => ({
      source: "merchant_payout" as const,
      method: `${row.method}_payout`,
      label: methodLabels[`${row.method}_payout`] ?? `Pago a comerciante · ${row.method}`,
      transactionCount: numeric(row.transactionCount),
      amountUsd: numeric(row.amountUsd),
      amountBs: numeric(row.amountBs),
    })),
  ].map((row) => ({
    ...row,
    transactionCount: numeric(row.transactionCount),
    amountUsd: roundMoney(numeric(row.amountUsd)),
    amountBs: roundMoney(numeric(row.amountBs)),
  })).sort((a, b) => b.transactionCount - a.transactionCount || a.label.localeCompare(b.label));
  const requestCounts = requestCountRows[0];

  return {
    categories: categoryRows.map((row) => row.category),
    topProducts,
    topRequestedProducts: requestRows.map((row) => ({
      item: safeRequestLabel(row.item),
      requestCount: numeric(row.requestCount),
      openCount: numeric(row.openCount),
      resolvedCount: numeric(row.resolvedCount),
    })),
    paymentMethods,
    customerActivity: {
      activeCustomers,
      newCustomers: numeric(newCustomerRows[0]?.value),
      returningCustomers,
      partRequests: numeric(requestCounts?.partRequests),
      openPartRequests: numeric(requestCounts?.openPartRequests),
      resolvedPartRequests: numeric(requestCounts?.resolvedPartRequests),
    },
  };
}

async function loadWebPaymentMethods(input: FinanceBreakdownInput) {
  const eligibleOrders = db.select({ orderId: orderItemsTable.orderId })
    .from(orderItemsTable)
    .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
    .where(and(
      isNotNull(orderItemsTable.merchantId),
      ...(input.merchantId ? [eq(orderItemsTable.merchantId, input.merchantId)] : []),
      ...(input.category ? [eq(productsTable.category, input.category)] : []),
    ))
    .groupBy(orderItemsTable.orderId);
  const rows = await db.select({
    bank: paymentsTable.bank,
    transactionCount: sql<number>`count(*)::int`,
    amountUsd: sql<number>`coalesce(sum(${paymentsTable.amountBs} / ${ordersTable.exchangeRate}), 0)`,
    amountBs: sql<number>`coalesce(sum(${paymentsTable.amountBs}), 0)`,
  }).from(paymentsTable)
    .innerJoin(ordersTable, eq(paymentsTable.orderId, ordersTable.id))
    .where(and(
      eq(paymentsTable.status, "approved"),
      inArray(ordersTable.status, [...settledOrderStatuses]),
      gte(ordersTable.createdAt, input.startAt),
      lt(ordersTable.createdAt, input.endExclusive),
      inArray(ordersTable.id, eligibleOrders),
    ))
    .groupBy(paymentsTable.bank);
  return rows.map((row) => ({
    source: "web_payment" as const,
    method: "mobile_payment",
    label: `Pago móvil · ${row.bank}`,
    transactionCount: numeric(row.transactionCount),
    amountUsd: numeric(row.amountUsd),
    amountBs: numeric(row.amountBs),
  }));
}

async function loadPosPaymentMethods(input: FinanceBreakdownInput) {
  const eligibleSales = db.select({ saleId: merchantPosSaleItemsTable.saleId })
    .from(merchantPosSaleItemsTable)
    .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
    .where(and(
      ...(input.category ? [eq(productsTable.category, input.category)] : []),
    ))
    .groupBy(merchantPosSaleItemsTable.saleId);
  const scopedSales = db.select({
    saleId: merchantPosSaleItemsTable.saleId,
    scopedUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd}), 0)`.as("scoped_usd"),
  }).from(merchantPosSaleItemsTable)
    .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
    .where(and(...productFiltersFor(input)))
    .groupBy(merchantPosSaleItemsTable.saleId)
    .as("finance_scoped_sale_amount");
  const totalSales = db.select({
    saleId: merchantPosSaleItemsTable.saleId,
    totalUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd}), 0)`.as("total_usd"),
  }).from(merchantPosSaleItemsTable)
    .groupBy(merchantPosSaleItemsTable.saleId)
    .as("finance_total_sale_amount");
  const rows = await db.select({
    method: merchantPosPaymentsTable.method,
    transactionCount: sql<number>`count(*)::int`,
    amountUsd: sql<number>`coalesce(sum(${merchantPosPaymentsTable.amountUsd} * ${scopedSales.scopedUsd} / nullif(${totalSales.totalUsd}, 0)), 0)`,
    amountBs: sql<number>`coalesce(sum(${merchantPosPaymentsTable.amountBs} * ${scopedSales.scopedUsd} / nullif(${totalSales.totalUsd}, 0)), 0)`,
  }).from(merchantPosPaymentsTable)
    .innerJoin(merchantPosSalesTable, eq(merchantPosPaymentsTable.saleId, merchantPosSalesTable.id))
    .innerJoin(scopedSales, eq(merchantPosPaymentsTable.saleId, scopedSales.saleId))
    .innerJoin(totalSales, eq(merchantPosPaymentsTable.saleId, totalSales.saleId))
    .where(and(
      sql`${merchantPosSalesTable.status} <> 'void'`,
      gte(merchantPosSalesTable.createdAt, input.startAt),
      lt(merchantPosSalesTable.createdAt, input.endExclusive),
      ...(input.merchantId ? [eq(merchantPosSalesTable.merchantId, input.merchantId)] : []),
      inArray(merchantPosSalesTable.id, eligibleSales),
    ))
    .groupBy(merchantPosPaymentsTable.method);
  return rows.map((row) => ({
    source: "counter_payment" as const,
    method: row.method,
    label: methodLabels[row.method] ?? row.method,
    transactionCount: numeric(row.transactionCount),
    amountUsd: numeric(row.amountUsd),
    amountBs: numeric(row.amountBs),
  }));
}

function productFiltersFor(input: FinanceBreakdownInput) {
  return [
    ...(input.merchantId ? [eq(productsTable.merchantId, input.merchantId)] : []),
    ...(input.category ? [eq(productsTable.category, input.category)] : []),
  ];
}
