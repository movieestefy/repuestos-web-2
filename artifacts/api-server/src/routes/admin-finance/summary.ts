import { Router, type IRouter } from "express";
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, lt, sql } from "drizzle-orm";
import {
  ExportGlobalFinanceCsvQueryParams,
  GetGlobalFinanceSummaryQueryParams,
  GetGlobalFinanceSummaryResponse,
} from "@workspace/api-zod";
import {
  db,
  exchangeRatesTable,
  merchantCashbookEntriesTable,
  merchantInventoryVariantsTable,
  merchantPosSaleItemsTable,
  merchantPosSalesTable,
  merchantsTable,
  orderItemsTable,
  ordersTable,
  platformPayoutsTable,
  productsTable,
  productVariantsTable,
} from "@workspace/db";
import { requireAuth } from "../auth";
import { adminLimiter, financeExportLimiter } from "../../middlewares/rateLimiters";
import {
  csvCell,
  requireSuperAdmin,
  resolveFinanceRange,
  roundMoney,
  settledOrderStatuses,
  utcDate,
} from "./shared";
import { loadFinanceBreakdowns } from "./details";

const router: IRouter = Router();
const effectivePlatformProfitSql = sql<number>`CASE WHEN ${orderItemsTable.platformProfitUsd} = 0 AND ${orderItemsTable.route44ProfitUsd} > 0 THEN ${orderItemsTable.route44ProfitUsd} ELSE ${orderItemsTable.platformProfitUsd} END`;
const effectiveMerchantSubtotalSql = sql<number>`CASE WHEN ${orderItemsTable.merchantSubtotalUsd} = 0 AND ${orderItemsTable.merchantAmountUsd} > 0 THEN ${orderItemsTable.merchantAmountUsd} ELSE ${orderItemsTable.merchantSubtotalUsd} END`;

type AmountRow = { merchantId: string | null; amountUsd: number | string | null };
const amountMap = (rows: AmountRow[]) => new Map(
  rows.filter((row): row is AmountRow & { merchantId: string } => row.merchantId !== null)
    .map((row) => [row.merchantId, Number(row.amountUsd ?? 0)]),
);
const valueAt = (map: Map<string, number>, key: string) => map.get(key) ?? 0;
const sumValues = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

async function buildSummary(input: {
  startDate?: string;
  endDate?: string;
  merchantId?: string;
  category?: string;
}) {
  const range = resolveFinanceRange(input.startDate, input.endDate);
  if (!range) return null;
  const merchantFilter = input.merchantId ? [eq(merchantsTable.id, input.merchantId)] : [];
  const orderFilters = [
    inArray(ordersTable.status, [...settledOrderStatuses]),
    gte(ordersTable.createdAt, range.startAt),
    lt(ordersTable.createdAt, range.endExclusive),
    isNotNull(orderItemsTable.merchantId),
    ...(input.merchantId ? [eq(orderItemsTable.merchantId, input.merchantId)] : []),
  ];
  const productCategoryFilter = input.category ? [eq(productsTable.category, input.category)] : [];
  const [currentRateRow] = await db.select({
    value: exchangeRatesTable.value,
    effectiveDate: exchangeRatesTable.effectiveDate,
  }).from(exchangeRatesTable)
    .where(lte(exchangeRatesTable.effectiveDate, utcDate()))
    .orderBy(desc(exchangeRatesTable.effectiveDate), desc(exchangeRatesTable.createdAt))
    .limit(1);
  if (!currentRateRow || Number(currentRateRow.value) <= 0) throw new Error("No hay una tasa de cambio vigente.");
  const currentRate = Number(currentRateRow.value);

  const [merchantRows, periodSalesRows, periodPayoutRows, lifetimeSalesRows, lifetimePayoutRows,
    productInventoryRows, variantInventoryRows, catalogVariantInventoryRows, counterSalesRows, counterProfitRows, cashbookRows,
    dailyWebRows, dailyCounterRows, dailyCashRows, webOrderCountRows] = await Promise.all([
    db.select({
      merchantId: merchantsTable.id,
      name: merchantsTable.name,
      businessName: merchantsTable.businessName,
      city: merchantsTable.city,
      isVisible: merchantsTable.isVisible,
    }).from(merchantsTable).where(and(...merchantFilter)).orderBy(asc(merchantsTable.name)),
    db.select({
      merchantId: orderItemsTable.merchantId,
      gmvUsd: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd}), 0)`,
      gmvBs: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd} * ${ordersTable.exchangeRate}), 0)`,
      platformProfitUsd: sql<number>`coalesce(sum(${effectivePlatformProfitSql}), 0)`,
      platformProfitBs: sql<number>`coalesce(sum((${effectivePlatformProfitSql}) * ${ordersTable.exchangeRate}), 0)`,
      merchantEarningsUsd: sql<number>`coalesce(sum(${effectiveMerchantSubtotalSql}), 0)`,
      merchantEarningsBs: sql<number>`coalesce(sum((${effectiveMerchantSubtotalSql}) * ${ordersTable.exchangeRate}), 0)`,
    }).from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
      .where(and(...orderFilters, ...productCategoryFilter))
      .groupBy(orderItemsTable.merchantId),
    db.select({
      merchantId: platformPayoutsTable.merchantId,
      amountUsd: sql<number>`coalesce(sum(${platformPayoutsTable.amountUsd}), 0)`,
      amountBs: sql<number>`coalesce(sum(${platformPayoutsTable.amountBs}), 0)`,
    }).from(platformPayoutsTable)
      .where(and(
        gte(platformPayoutsTable.createdAt, range.startAt),
        lt(platformPayoutsTable.createdAt, range.endExclusive),
        ...(input.merchantId ? [eq(platformPayoutsTable.merchantId, input.merchantId)] : []),
      ))
      .groupBy(platformPayoutsTable.merchantId),
    db.select({
      merchantId: orderItemsTable.merchantId,
      amountUsd: sql<number>`coalesce(sum(${effectiveMerchantSubtotalSql}), 0)`,
    }).from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .where(and(
        inArray(ordersTable.status, [...settledOrderStatuses]),
        isNotNull(orderItemsTable.merchantId),
        ...(input.merchantId ? [eq(orderItemsTable.merchantId, input.merchantId)] : []),
      ))
      .groupBy(orderItemsTable.merchantId),
    db.select({
      merchantId: platformPayoutsTable.merchantId,
      amountUsd: sql<number>`coalesce(sum(${platformPayoutsTable.amountUsd}), 0)`,
    }).from(platformPayoutsTable)
      .where(input.merchantId ? eq(platformPayoutsTable.merchantId, input.merchantId) : sql`true`)
      .groupBy(platformPayoutsTable.merchantId),
    db.select({
      merchantId: productsTable.merchantId,
      costUsd: sql<number>`coalesce(sum(${productsTable.basePriceUsd} * ${productsTable.stock}), 0)`,
      retailUsd: sql<number>`coalesce(sum(${productsTable.priceUsd} * ${productsTable.stock}), 0)`,
    }).from(productsTable)
      .where(and(
        ...(input.merchantId ? [eq(productsTable.merchantId, input.merchantId)] : []),
        ...productCategoryFilter,
      ))
      .groupBy(productsTable.merchantId),
    db.select({
      merchantId: merchantInventoryVariantsTable.merchantId,
      costUsd: sql<number>`coalesce(sum(${merchantInventoryVariantsTable.basePriceUsd} * ${merchantInventoryVariantsTable.stock}), 0)`,
      retailUsd: sql<number>`coalesce(sum(${merchantInventoryVariantsTable.priceUsd} * ${merchantInventoryVariantsTable.stock}), 0)`,
    }).from(merchantInventoryVariantsTable)
      .innerJoin(productsTable, eq(merchantInventoryVariantsTable.productId, productsTable.id))
      .where(and(
        ...(input.merchantId ? [eq(merchantInventoryVariantsTable.merchantId, input.merchantId)] : []),
        ...productCategoryFilter,
      ))
      .groupBy(merchantInventoryVariantsTable.merchantId),
    db.select({
      merchantId: productsTable.merchantId,
      costUsd: sql<number>`coalesce(sum(${productVariantsTable.basePriceUsd} * ${productVariantsTable.stock}), 0)`,
      retailUsd: sql<number>`coalesce(sum(${productVariantsTable.priceUsd} * ${productVariantsTable.stock}), 0)`,
    }).from(productVariantsTable)
      .innerJoin(productsTable, eq(productVariantsTable.productId, productsTable.id))
      .where(and(
        eq(productVariantsTable.isVisible, true),
        ...(input.merchantId ? [eq(productsTable.merchantId, input.merchantId)] : []),
        ...productCategoryFilter,
      ))
      .groupBy(productsTable.merchantId),
    db.select({
      merchantId: merchantPosSalesTable.merchantId,
      amountUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd}), 0)`,
      amountBs: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd} * ${merchantPosSalesTable.exchangeRate}), 0)`,
      saleCount: sql<number>`count(distinct ${merchantPosSalesTable.id})::int`,
    }).from(merchantPosSaleItemsTable)
      .innerJoin(merchantPosSalesTable, eq(merchantPosSaleItemsTable.saleId, merchantPosSalesTable.id))
      .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
      .where(and(
        sql`${merchantPosSalesTable.status} <> 'void'`,
        gte(merchantPosSalesTable.createdAt, range.startAt),
        lt(merchantPosSalesTable.createdAt, range.endExclusive),
        ...(input.merchantId ? [eq(merchantPosSalesTable.merchantId, input.merchantId)] : []),
        ...productCategoryFilter,
      ))
      .groupBy(merchantPosSalesTable.merchantId),
    db.select({
      merchantId: merchantPosSalesTable.merchantId,
      amountUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd} - ${merchantPosSaleItemsTable.costUsd}), 0)`,
      amountBs: sql<number>`coalesce(sum((${merchantPosSaleItemsTable.subtotalUsd} - ${merchantPosSaleItemsTable.costUsd}) * ${merchantPosSalesTable.exchangeRate}), 0)`,
    }).from(merchantPosSaleItemsTable)
      .innerJoin(merchantPosSalesTable, eq(merchantPosSaleItemsTable.saleId, merchantPosSalesTable.id))
      .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
      .where(and(
        sql`${merchantPosSalesTable.status} <> 'void'`,
        gte(merchantPosSalesTable.createdAt, range.startAt),
        lt(merchantPosSalesTable.createdAt, range.endExclusive),
        ...(input.merchantId ? [eq(merchantPosSalesTable.merchantId, input.merchantId)] : []),
        ...productCategoryFilter,
      ))
      .groupBy(merchantPosSalesTable.merchantId),
    db.select({
      merchantId: merchantCashbookEntriesTable.merchantId,
      cashInUsd: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'in' then ${merchantCashbookEntriesTable.amountUsd} else 0 end), 0)`,
      cashOutUsd: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'out' then ${merchantCashbookEntriesTable.amountUsd} else 0 end), 0)`,
      cashInBs: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'in' then ${merchantCashbookEntriesTable.amountBs} else 0 end), 0)`,
      cashOutBs: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'out' then ${merchantCashbookEntriesTable.amountBs} else 0 end), 0)`,
    }).from(merchantCashbookEntriesTable)
      .where(and(
        gte(merchantCashbookEntriesTable.createdAt, range.startAt),
        lt(merchantCashbookEntriesTable.createdAt, range.endExclusive),
        ...(input.merchantId ? [eq(merchantCashbookEntriesTable.merchantId, input.merchantId)] : []),
      ))
      .groupBy(merchantCashbookEntriesTable.merchantId),
    db.select({
      date: sql<string>`to_char(${ordersTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      gmvUsd: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd}), 0)`,
      gmvBs: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd} * ${ordersTable.exchangeRate}), 0)`,
      platformProfitUsd: sql<number>`coalesce(sum(${effectivePlatformProfitSql}), 0)`,
      platformProfitBs: sql<number>`coalesce(sum((${effectivePlatformProfitSql}) * ${ordersTable.exchangeRate}), 0)`,
    }).from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
      .where(and(...orderFilters, ...productCategoryFilter))
      .groupBy(sql`to_char(${ordersTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`)
      .orderBy(asc(sql`to_char(${ordersTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`)),
    db.select({
      date: sql<string>`to_char(${merchantPosSalesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      amountUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd}), 0)`,
      amountBs: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd} * ${merchantPosSalesTable.exchangeRate}), 0)`,
    }).from(merchantPosSaleItemsTable)
      .innerJoin(merchantPosSalesTable, eq(merchantPosSaleItemsTable.saleId, merchantPosSalesTable.id))
      .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
      .where(and(
        sql`${merchantPosSalesTable.status} <> 'void'`,
        gte(merchantPosSalesTable.createdAt, range.startAt),
        lt(merchantPosSalesTable.createdAt, range.endExclusive),
        ...(input.merchantId ? [eq(merchantPosSalesTable.merchantId, input.merchantId)] : []),
        ...productCategoryFilter,
      ))
      .groupBy(sql`to_char(${merchantPosSalesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`)
      .orderBy(asc(sql`to_char(${merchantPosSalesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`)),
    db.select({
      date: sql<string>`to_char(${merchantCashbookEntriesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      amountUsd: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'in' then ${merchantCashbookEntriesTable.amountUsd} else -${merchantCashbookEntriesTable.amountUsd} end), 0)`,
      amountBs: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'in' then ${merchantCashbookEntriesTable.amountBs} else -${merchantCashbookEntriesTable.amountBs} end), 0)`,
    }).from(merchantCashbookEntriesTable)
      .where(and(
        gte(merchantCashbookEntriesTable.createdAt, range.startAt),
        lt(merchantCashbookEntriesTable.createdAt, range.endExclusive),
        ...(input.merchantId ? [eq(merchantCashbookEntriesTable.merchantId, input.merchantId)] : []),
      ))
      .groupBy(sql`to_char(${merchantCashbookEntriesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`)
      .orderBy(asc(sql`to_char(${merchantCashbookEntriesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`)),
    db.select({
      value: sql<number>`count(distinct ${orderItemsTable.orderId})::int`,
    }).from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
      .where(and(...orderFilters, ...productCategoryFilter)),
  ]);

  const merchantById = new Map(merchantRows.map((merchant) => [merchant.merchantId, merchant]));
  if (input.merchantId && !merchantById.has(input.merchantId)) {
    return { ok: false as const, error: "El comercio seleccionado no existe.", status: 404 as const };
  }
  const convert = (value: number) => roundMoney(value * currentRate);
  const periodSalesByMerchant = new Map(periodSalesRows.map((row) => [row.merchantId!, {
    gmvUsd: Number(row.gmvUsd ?? 0),
    gmvBs: Number(row.gmvBs ?? 0),
    platformProfitUsd: Number(row.platformProfitUsd ?? 0),
    platformProfitBs: Number(row.platformProfitBs ?? 0),
    merchantEarningsUsd: Number(row.merchantEarningsUsd ?? 0),
    merchantEarningsBs: Number(row.merchantEarningsBs ?? 0),
  }]));
  const periodPayoutByMerchant = new Map(periodPayoutRows.map((row) => [row.merchantId, {
    amountUsd: Number(row.amountUsd ?? 0),
    amountBs: Number(row.amountBs ?? 0),
  }]));
  const lifetimeEarningsByMerchant = amountMap(lifetimeSalesRows);
  const lifetimePayoutByMerchant = amountMap(lifetimePayoutRows);
  const counterSalesByMerchant = new Map(counterSalesRows.map((row) => [row.merchantId, {
    amountUsd: Number(row.amountUsd ?? 0),
    amountBs: Number(row.amountBs ?? 0),
    saleCount: Number(row.saleCount ?? 0),
  }]));
  const counterProfitByMerchant = new Map(counterProfitRows.map((row) => [row.merchantId, {
    amountUsd: Number(row.amountUsd ?? 0),
    amountBs: Number(row.amountBs ?? 0),
  }]));
  const cashByMerchant = new Map(cashbookRows.map((row) => [row.merchantId, {
    cashInUsd: Number(row.cashInUsd ?? 0),
    cashOutUsd: Number(row.cashOutUsd ?? 0),
    cashInBs: Number(row.cashInBs ?? 0),
    cashOutBs: Number(row.cashOutBs ?? 0),
  }]));
  const inventoryByMerchant = new Map<string, { costUsd: number; retailUsd: number }>();
  for (const row of [...productInventoryRows, ...variantInventoryRows, ...catalogVariantInventoryRows]) {
    const current = inventoryByMerchant.get(row.merchantId) ?? { costUsd: 0, retailUsd: 0 };
    current.costUsd += Number(row.costUsd ?? 0);
    current.retailUsd += Number(row.retailUsd ?? 0);
    inventoryByMerchant.set(row.merchantId, current);
  }

  const merchants = merchantRows.map((merchant) => {
    const sales = periodSalesByMerchant.get(merchant.merchantId);
    const inventory = inventoryByMerchant.get(merchant.merchantId) ?? { costUsd: 0, retailUsd: 0 };
    return {
      merchantId: merchant.merchantId,
      merchantName: merchant.businessName?.trim() || merchant.name,
      city: merchant.city,
      isVisible: merchant.isVisible,
      gmvUsd: roundMoney(sales?.gmvUsd ?? 0),
       gmvBs: roundMoney(sales?.gmvBs ?? 0),
      platformProfitUsd: roundMoney(sales?.platformProfitUsd ?? 0),
       platformProfitBs: roundMoney(sales?.platformProfitBs ?? 0),
      merchantEarningsUsd: roundMoney(sales?.merchantEarningsUsd ?? 0),
       merchantEarningsBs: roundMoney(sales?.merchantEarningsBs ?? 0),
       periodPayoutUsd: roundMoney(periodPayoutByMerchant.get(merchant.merchantId)?.amountUsd ?? 0),
       periodPayoutBs: roundMoney(periodPayoutByMerchant.get(merchant.merchantId)?.amountBs ?? 0),
       outstandingPayoutUsd: roundMoney(
        valueAt(lifetimeEarningsByMerchant, merchant.merchantId) - valueAt(lifetimePayoutByMerchant, merchant.merchantId),
      ),
       outstandingPayoutBs: convert(
         valueAt(lifetimeEarningsByMerchant, merchant.merchantId) - valueAt(lifetimePayoutByMerchant, merchant.merchantId),
       ),
      inventoryCostUsd: roundMoney(inventory.costUsd),
       inventoryCostBs: convert(inventory.costUsd),
      inventoryRetailUsd: roundMoney(inventory.retailUsd),
       inventoryRetailBs: convert(inventory.retailUsd),
      inventoryMarginUsd: roundMoney(inventory.retailUsd - inventory.costUsd),
       inventoryMarginBs: convert(inventory.retailUsd - inventory.costUsd),
    };
  }).sort((a, b) => b.outstandingPayoutUsd - a.outstandingPayoutUsd);

  const totalGmvUsd = sumValues(merchants.map((item) => item.gmvUsd));
  const totalGmvBs = sumValues(merchants.map((item) => item.gmvBs));
  const totalPlatformProfitUsd = sumValues(merchants.map((item) => item.platformProfitUsd));
  const totalPlatformProfitBs = sumValues(merchants.map((item) => item.platformProfitBs));
  const totalMerchantEarningsUsd = sumValues(merchants.map((item) => item.merchantEarningsUsd));
  const totalMerchantEarningsBs = sumValues(merchants.map((item) => item.merchantEarningsBs));
  const totalPayoutsUsd = sumValues([...periodPayoutByMerchant.values()].map((item) => item.amountUsd));
  const totalPayoutsBs = sumValues([...periodPayoutByMerchant.values()].map((item) => item.amountBs));
  const outstandingPayoutUsd = sumValues(merchants.map((item) => item.outstandingPayoutUsd));
  const counterSalesUsd = sumValues([...counterSalesByMerchant.values()].map((item) => item.amountUsd));
  const counterSalesBs = sumValues([...counterSalesByMerchant.values()].map((item) => item.amountBs));
  const counterSaleCount = sumValues([...counterSalesByMerchant.values()].map((item) => item.saleCount));
  const counterGrossProfitUsd = sumValues([...counterProfitByMerchant.values()].map((value) => value.amountUsd));
  const counterGrossProfitBs = sumValues([...counterProfitByMerchant.values()].map((value) => value.amountBs));
  const cashInUsd = sumValues([...cashByMerchant.values()].map((item) => item.cashInUsd));
  const cashOutUsd = sumValues([...cashByMerchant.values()].map((item) => item.cashOutUsd));
  const cashInBs = sumValues([...cashByMerchant.values()].map((item) => item.cashInBs));
  const cashOutBs = sumValues([...cashByMerchant.values()].map((item) => item.cashOutBs));
  const inventoryCostUsd = sumValues(merchants.map((item) => item.inventoryCostUsd));
  const inventoryCostBs = sumValues(merchants.map((item) => item.inventoryCostBs));
  const inventoryRetailUsd = sumValues(merchants.map((item) => item.inventoryRetailUsd));
  const inventoryRetailBs = sumValues(merchants.map((item) => item.inventoryRetailBs));

  const dailyMap = new Map<string, {
    gmvUsd: number; gmvBs: number; platformProfitUsd: number; platformProfitBs: number;
    counterSalesUsd: number; counterSalesBs: number; cashNetUsd: number; cashNetBs: number;
  }>();
  const getDaily = (date: string) => {
    const existing = dailyMap.get(date) ?? {
      gmvUsd: 0, gmvBs: 0, platformProfitUsd: 0, platformProfitBs: 0,
      counterSalesUsd: 0, counterSalesBs: 0, cashNetUsd: 0, cashNetBs: 0,
    };
    dailyMap.set(date, existing);
    return existing;
  };
  for (const row of dailyWebRows) {
    const day = getDaily(row.date);
    day.gmvUsd += Number(row.gmvUsd ?? 0);
    day.gmvBs += Number(row.gmvBs ?? 0);
    day.platformProfitUsd += Number(row.platformProfitUsd ?? 0);
    day.platformProfitBs += Number(row.platformProfitBs ?? 0);
  }
  for (const row of dailyCounterRows) {
    const day = getDaily(row.date);
    day.counterSalesUsd += Number(row.amountUsd ?? 0);
    day.counterSalesBs += Number(row.amountBs ?? 0);
  }
  for (const row of dailyCashRows) {
    const day = getDaily(row.date);
    day.cashNetUsd += Number(row.amountUsd ?? 0);
    day.cashNetBs += Number(row.amountBs ?? 0);
  }
  const daily: Array<{
    date: string; gmvUsd: number; gmvBs: number; platformProfitUsd: number; platformProfitBs: number;
    counterSalesUsd: number; counterSalesBs: number; cashNetUsd: number; cashNetBs: number;
  }> = [];
  for (const day = new Date(range.startAt); day < range.endExclusive; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    const row = getDaily(date);
    daily.push({
      date,
      gmvUsd: roundMoney(row.gmvUsd),
      gmvBs: roundMoney(row.gmvBs),
      platformProfitUsd: roundMoney(row.platformProfitUsd),
      platformProfitBs: roundMoney(row.platformProfitBs),
      counterSalesUsd: roundMoney(row.counterSalesUsd),
      counterSalesBs: roundMoney(row.counterSalesBs),
      cashNetUsd: roundMoney(row.cashNetUsd),
      cashNetBs: roundMoney(row.cashNetBs),
    });
  }

  const totals = {
    gmvUsd: roundMoney(totalGmvUsd),
    gmvBs: roundMoney(totalGmvBs),
    platformProfitUsd: roundMoney(totalPlatformProfitUsd),
    platformProfitBs: roundMoney(totalPlatformProfitBs),
    merchantEarningsUsd: roundMoney(totalMerchantEarningsUsd),
    merchantEarningsBs: roundMoney(totalMerchantEarningsBs),
    payoutsUsd: roundMoney(totalPayoutsUsd),
    payoutsBs: roundMoney(totalPayoutsBs),
    outstandingPayoutUsd: roundMoney(outstandingPayoutUsd),
    outstandingPayoutBs: convert(outstandingPayoutUsd),
    counterSalesUsd: roundMoney(counterSalesUsd),
    counterSalesBs: roundMoney(counterSalesBs),
    counterGrossProfitUsd: roundMoney(counterGrossProfitUsd),
    counterGrossProfitBs: roundMoney(counterGrossProfitBs),
    cashInUsd: roundMoney(cashInUsd),
    cashInBs: roundMoney(cashInBs),
    cashOutUsd: roundMoney(cashOutUsd),
    cashOutBs: roundMoney(cashOutBs),
    cashNetUsd: roundMoney(cashInUsd - cashOutUsd),
    cashNetBs: roundMoney(cashInBs - cashOutBs),
    inventoryCostUsd: roundMoney(inventoryCostUsd),
    inventoryCostBs: roundMoney(inventoryCostBs),
    inventoryRetailUsd: roundMoney(inventoryRetailUsd),
    inventoryRetailBs: roundMoney(inventoryRetailBs),
    inventoryMarginUsd: roundMoney(inventoryRetailUsd - inventoryCostUsd),
    inventoryMarginBs: convert(inventoryRetailUsd - inventoryCostUsd),
    webOrdersCount: Number(webOrderCountRows[0]?.value ?? 0),
    counterSaleCount,
    merchantCount: merchantRows.length,
  };
  const breakdowns = await loadFinanceBreakdowns({
    startAt: range.startAt,
    endExclusive: range.endExclusive,
    merchantId: input.merchantId,
    category: input.category,
    currentRate,
  });
  if (input.category && !breakdowns.categories.includes(input.category)) {
    return { ok: false as const, error: "La categoría seleccionada no existe para este filtro.", status: 404 as const };
  }

  return {
    ok: true as const,
    data: GetGlobalFinanceSummaryResponse.parse({
      startDate: range.startDate,
      endDate: range.endDate,
      currentRate,
      currentRateDate: currentRateRow.effectiveDate,
      category: input.category ?? null,
      categories: breakdowns.categories,
      totals,
      daily,
      merchants,
      topProducts: breakdowns.topProducts,
      topRequestedProducts: breakdowns.topRequestedProducts,
      paymentMethods: breakdowns.paymentMethods,
      customerActivity: breakdowns.customerActivity,
    }),
  };
}

router.get("/admin/global-finance", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  if (!requireSuperAdmin(req, res)) return;
  const parsed = GetGlobalFinanceSummaryQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa las fechas y el comercio seleccionados." });
    return;
  }
  if (!resolveFinanceRange(parsed.data.startDate, parsed.data.endDate)) {
    res.status(400).json({ error: "El período no puede superar 367 días." });
    return;
  }
  try {
    const built = await buildSummary(parsed.data);
    if (!built) {
      res.status(400).json({ error: "Revisa las fechas y el comercio seleccionados." });
      return;
    }
    if (!built.ok) {
      res.status(built.status).json({ error: built.error });
      return;
    }
    res.json(built.data);
  } catch (error) {
    if (error instanceof Error && error.message === "No hay una tasa de cambio vigente.") {
      res.status(503).json({ error: error.message });
      return;
    }
    next(error);
  }
});

router.get("/admin/global-finance/export", requireAuth, financeExportLimiter, async (req, res, next): Promise<void> => {
  if (!requireSuperAdmin(req, res)) return;
  const parsed = ExportGlobalFinanceCsvQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa las fechas y el comercio seleccionados." });
    return;
  }
  if (!resolveFinanceRange(parsed.data.startDate, parsed.data.endDate)) {
    res.status(400).json({ error: "El período no puede superar 367 días." });
    return;
  }
  try {
    const built = await buildSummary(parsed.data);
    if (!built) {
      res.status(400).json({ error: "Revisa las fechas y el comercio seleccionados." });
      return;
    }
    if (!built.ok) {
      res.status(built.status).json({ error: built.error });
      return;
    }
    const result = built.data;
    const scopeName = parsed.data.merchantId ? result.merchants[0]?.merchantName ?? "Comercio" : "Todos";
    const categoryName = result.category ?? "Todas";
    const rows: Array<Array<string | number>> = [
      ["Tipo", "Fecha", "Comercio", "Categoría", "Concepto", "USD", "Bs", "Cantidad"],
      ["Parámetros", result.currentRateDate, scopeName, categoryName, "Tasa vigente (Bs / USD)", 1, result.currentRate, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, categoryName, "GMV web confirmado", result.totals.gmvUsd, result.totals.gmvBs, result.totals.webOrdersCount],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, categoryName, "Ganancia Ruta 44", result.totals.platformProfitUsd, result.totals.platformProfitBs, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, categoryName, "Ganancias comerciantes (período)", result.totals.merchantEarningsUsd, result.totals.merchantEarningsBs, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, "Todas", "Pagos a comerciantes", result.totals.payoutsUsd, result.totals.payoutsBs, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, "Todas", "Saldo histórico pendiente de liquidar", result.totals.outstandingPayoutUsd, result.totals.outstandingPayoutBs, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, categoryName, "Ventas de mostrador", result.totals.counterSalesUsd, result.totals.counterSalesBs, result.totals.counterSaleCount],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, categoryName, "Margen del inventario", result.totals.inventoryMarginUsd, result.totals.inventoryMarginBs, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, "Todas", "Entradas de caja", result.totals.cashInUsd, result.totals.cashInBs, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, "Todas", "Salidas de caja", result.totals.cashOutUsd, result.totals.cashOutBs, ""],
      ["Resumen", `${result.startDate} - ${result.endDate}`, scopeName, "Todas", "Neto de caja", result.totals.cashNetUsd, result.totals.cashNetBs, ""],
      ...result.merchants.map((merchant) => [
        "Comercio", "", merchant.merchantName, "Todas", "Saldo histórico pendiente de liquidar",
        merchant.outstandingPayoutUsd, merchant.outstandingPayoutBs, "",
      ]),
      ...result.topProducts.map((product) => [
        "Producto", "", product.merchantName, product.category, product.productName,
        product.webRevenueUsd + product.counterRevenueUsd, product.webRevenueBs + product.counterRevenueBs, product.quantity,
      ]),
      ...result.topRequestedProducts.map((item) => [
        "Solicitud", "", scopeName, "Sin categoría", item.item, "", "", item.requestCount,
      ]),
      ...result.paymentMethods.map((method) => [
        "Método de pago", "", scopeName, categoryName, method.label, method.amountUsd, method.amountBs, method.transactionCount,
      ]),
      ["Clientes", "", scopeName, categoryName, "Compradores activos", "", "", result.customerActivity.activeCustomers],
      ["Clientes", "", "Todos", "General", "Nuevas cuentas de cliente", "", "", result.customerActivity.newCustomers],
      ["Clientes", "", scopeName, categoryName, "Compradores recurrentes", "", "", result.customerActivity.returningCustomers],
      ["Solicitudes", "", scopeName, "Sin categoría", "Solicitudes de repuestos abiertas", "", "", result.customerActivity.openPartRequests],
      ...result.daily.map((day) => [
        "Tendencia", day.date, scopeName, categoryName, "GMV web confirmado", day.gmvUsd, day.gmvBs, "",
      ]),
    ];
    const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="ruta44-finanzas-globales-${result.startDate}-${result.endDate}.csv"`);
    res.send(`\uFEFF${csv}`);
  } catch (error) {
    next(error);
  }
});

export { buildSummary };
export default router;
