import { Router, type IRouter } from "express";
import { and, count, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import {
  ListGlobalFinanceMovementsQueryParams,
  ListGlobalFinanceMovementsResponse,
} from "@workspace/api-zod";
import {
  db,
  merchantCashbookEntriesTable,
  merchantPosSaleItemsTable,
  merchantPosSalesTable,
  merchantsTable,
  orderItemsTable,
  ordersTable,
  platformPayoutsTable,
  productsTable,
} from "@workspace/db";
import { requireAuth } from "../auth";
import { adminLimiter } from "../../middlewares/rateLimiters";
import { requireSuperAdmin, resolveFinanceRange, roundMoney, settledOrderStatuses } from "./shared";

const router: IRouter = Router();

router.get("/admin/global-finance/movements", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  if (!requireSuperAdmin(req, res)) return;
  const parsed = ListGlobalFinanceMovementsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa las fechas, el comercio y la página solicitada." });
    return;
  }
  const range = resolveFinanceRange(parsed.data.startDate, parsed.data.endDate);
  if (!range) {
    res.status(400).json({ error: "El período no puede superar 367 días." });
    return;
  }

  const page = parsed.data.page ?? 1;
  const pageSize = parsed.data.pageSize ?? 25;
  const take = (page - 1) * pageSize + pageSize;
  const merchantId = parsed.data.merchantId;
  const category = parsed.data.category;
  const movementType = parsed.data.movementType;
  const webFilters = [
    inArray(ordersTable.status, [...settledOrderStatuses]),
    gte(ordersTable.createdAt, range.startAt),
    lt(ordersTable.createdAt, range.endExclusive),
    isNotNull(orderItemsTable.merchantId),
    ...(merchantId ? [eq(orderItemsTable.merchantId, merchantId)] : []),
    ...(category ? [eq(productsTable.category, category)] : []),
  ];
  const posFilters = [
    sql`${merchantPosSalesTable.status} <> 'void'`,
    gte(merchantPosSalesTable.createdAt, range.startAt),
    lt(merchantPosSalesTable.createdAt, range.endExclusive),
    ...(merchantId ? [eq(merchantPosSalesTable.merchantId, merchantId)] : []),
    ...(category ? [eq(productsTable.category, category)] : []),
  ];
  try {
    if (merchantId) {
      const [merchant] = await db.select({ id: merchantsTable.id }).from(merchantsTable).where(eq(merchantsTable.id, merchantId)).limit(1);
      if (!merchant) {
        res.status(404).json({ error: "El comercio seleccionado no existe." });
        return;
      }
    }
    if (category) {
      const [categoryRow] = await db.select({ category: productsTable.category }).from(productsTable)
        .where(and(
          eq(productsTable.category, category),
          ...(merchantId ? [eq(productsTable.merchantId, merchantId)] : []),
        ))
        .limit(1);
      if (!categoryRow) {
        res.status(404).json({ error: "La categoría seleccionada no existe para este filtro." });
        return;
      }
    }
    const groupedWebOrders = db.select({
      orderId: ordersTable.id,
      merchantId: orderItemsTable.merchantId,
      category: productsTable.category,
    }).from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
      .where(and(...webFilters))
      .groupBy(ordersTable.id, orderItemsTable.merchantId, productsTable.category)
      .as("global_web_movements");
    const groupedCounterSales = db.select({
      saleId: merchantPosSalesTable.id,
      category: productsTable.category,
    }).from(merchantPosSaleItemsTable)
      .innerJoin(merchantPosSalesTable, eq(merchantPosSaleItemsTable.saleId, merchantPosSalesTable.id))
      .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
      .where(and(...posFilters))
      .groupBy(merchantPosSalesTable.id, productsTable.category)
      .as("global_counter_movements");

    const [
      webRows, webCountRows, counterRows, counterCountRows,
      cashRows, cashCountRows, payoutRows, payoutCountRows,
    ] = await Promise.all([
      db.select({
        id: ordersTable.id,
        merchantId: orderItemsTable.merchantId,
        merchantName: sql<string>`coalesce(${merchantsTable.businessName}, ${merchantsTable.name})`,
        dateTime: ordersTable.createdAt,
        amountUsd: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd}), 0)`,
        amountBs: sql<number>`coalesce(sum(${orderItemsTable.subtotalUsd} * ${ordersTable.exchangeRate}), 0)`,
        category: productsTable.category,
      }).from(orderItemsTable)
        .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
        .innerJoin(productsTable, eq(orderItemsTable.productId, productsTable.id))
        .innerJoin(merchantsTable, eq(orderItemsTable.merchantId, merchantsTable.id))
        .where(and(...webFilters))
        .groupBy(ordersTable.id, ordersTable.createdAt, orderItemsTable.merchantId, merchantsTable.id, merchantsTable.name, merchantsTable.businessName, productsTable.category)
        .orderBy(desc(ordersTable.createdAt))
        .limit(take),
      db.select({ value: count() }).from(groupedWebOrders),
      db.select({
        id: merchantPosSalesTable.id,
        merchantId: merchantPosSalesTable.merchantId,
        merchantName: sql<string>`coalesce(${merchantsTable.businessName}, ${merchantsTable.name})`,
        dateTime: merchantPosSalesTable.createdAt,
        amountUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd}), 0)`,
        amountBs: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.subtotalUsd} * ${merchantPosSalesTable.exchangeRate}), 0)`,
        saleNumber: merchantPosSalesTable.saleNumber,
        category: productsTable.category,
      }).from(merchantPosSaleItemsTable)
        .innerJoin(merchantPosSalesTable, eq(merchantPosSaleItemsTable.saleId, merchantPosSalesTable.id))
        .innerJoin(productsTable, eq(merchantPosSaleItemsTable.productId, productsTable.id))
        .innerJoin(merchantsTable, eq(merchantPosSalesTable.merchantId, merchantsTable.id))
        .where(and(...posFilters))
        .groupBy(merchantPosSalesTable.id, merchantPosSalesTable.merchantId, merchantPosSalesTable.createdAt, merchantPosSalesTable.saleNumber, merchantsTable.id, merchantsTable.name, merchantsTable.businessName, productsTable.category)
        .orderBy(desc(merchantPosSalesTable.createdAt))
        .limit(take),
      db.select({ value: count() }).from(groupedCounterSales),
      db.select({
        id: merchantCashbookEntriesTable.id,
        merchantId: merchantCashbookEntriesTable.merchantId,
        merchantName: sql<string>`coalesce(${merchantsTable.businessName}, ${merchantsTable.name})`,
        dateTime: merchantCashbookEntriesTable.createdAt,
        amountUsd: merchantCashbookEntriesTable.amountUsd,
        amountBs: merchantCashbookEntriesTable.amountBs,
        currency: merchantCashbookEntriesTable.currency,
        direction: merchantCashbookEntriesTable.direction,
        method: merchantCashbookEntriesTable.method,
        note: merchantCashbookEntriesTable.note,
        entryType: merchantCashbookEntriesTable.entryType,
      }).from(merchantCashbookEntriesTable)
        .innerJoin(merchantsTable, eq(merchantCashbookEntriesTable.merchantId, merchantsTable.id))
        .where(and(
          gte(merchantCashbookEntriesTable.createdAt, range.startAt),
          lt(merchantCashbookEntriesTable.createdAt, range.endExclusive),
          ...(merchantId ? [eq(merchantCashbookEntriesTable.merchantId, merchantId)] : []),
        ))
        .orderBy(desc(merchantCashbookEntriesTable.createdAt))
        .limit(take),
      db.select({ value: count() }).from(merchantCashbookEntriesTable)
        .where(and(
          gte(merchantCashbookEntriesTable.createdAt, range.startAt),
          lt(merchantCashbookEntriesTable.createdAt, range.endExclusive),
          ...(merchantId ? [eq(merchantCashbookEntriesTable.merchantId, merchantId)] : []),
        )),
      db.select({
        id: platformPayoutsTable.id,
        merchantId: platformPayoutsTable.merchantId,
        merchantName: sql<string>`coalesce(${merchantsTable.businessName}, ${merchantsTable.name})`,
        dateTime: platformPayoutsTable.createdAt,
        amountUsd: platformPayoutsTable.amountUsd,
        amountBs: platformPayoutsTable.amountBs,
        currency: platformPayoutsTable.currency,
        method: platformPayoutsTable.method,
        reference: platformPayoutsTable.reference,
        note: platformPayoutsTable.note,
      }).from(platformPayoutsTable)
        .innerJoin(merchantsTable, eq(platformPayoutsTable.merchantId, merchantsTable.id))
        .where(and(
          gte(platformPayoutsTable.createdAt, range.startAt),
          lt(platformPayoutsTable.createdAt, range.endExclusive),
          ...(merchantId ? [eq(platformPayoutsTable.merchantId, merchantId)] : []),
        ))
        .orderBy(desc(platformPayoutsTable.createdAt))
        .limit(take),
      db.select({ value: count() }).from(platformPayoutsTable)
        .where(and(
          gte(platformPayoutsTable.createdAt, range.startAt),
          lt(platformPayoutsTable.createdAt, range.endExclusive),
          ...(merchantId ? [eq(platformPayoutsTable.merchantId, merchantId)] : []),
        )),
    ]);

    const items = [
      ...webRows.map((row) => ({
        id: `web:${row.id}:${row.merchantId}`,
        movementType: "web_sale" as const,
        dateTime: row.dateTime.toISOString(),
        merchantId: row.merchantId!,
        merchantName: row.merchantName,
        category: row.category,
        description: `Pedido web ${row.id.slice(0, 8)}`,
        amountUsd: roundMoney(Number(row.amountUsd)),
        amountBs: roundMoney(Number(row.amountBs)),
        currency: "USD" as const,
        direction: "in" as const,
        method: "Venta web",
        reference: row.id,
        timestamp: row.dateTime.getTime(),
      })),
      ...counterRows.map((row) => ({
        id: `pos:${row.id}`,
        movementType: "counter_sale" as const,
        dateTime: row.dateTime.toISOString(),
        merchantId: row.merchantId,
        merchantName: row.merchantName,
        category: row.category,
        description: `Venta de mostrador ${row.saleNumber}`,
        amountUsd: roundMoney(Number(row.amountUsd)),
        amountBs: roundMoney(Number(row.amountBs)),
        currency: "USD" as const,
        direction: "neutral" as const,
        method: "Punto de venta",
        reference: row.saleNumber,
        timestamp: row.dateTime.getTime(),
      })),
      ...cashRows.map((row) => ({
        id: `cash:${row.id}`,
        movementType: "cashbook" as const,
        dateTime: row.dateTime.toISOString(),
        merchantId: row.merchantId,
        merchantName: row.merchantName,
        category: null,
        description: row.note || row.entryType,
        amountUsd: roundMoney(Number(row.amountUsd)),
        amountBs: roundMoney(Number(row.amountBs)),
        currency: row.currency === "Bs" ? "Bs" as const : "USD" as const,
        direction: row.direction === "out" ? "out" as const : "in" as const,
        method: row.method,
        reference: null,
        timestamp: row.dateTime.getTime(),
      })),
      ...payoutRows.map((row) => ({
        id: `payout:${row.id}`,
        movementType: "merchant_payout" as const,
        dateTime: row.dateTime.toISOString(),
        merchantId: row.merchantId,
        merchantName: row.merchantName,
        category: null,
        description: row.note || `Pago a comerciante · ${row.reference}`,
        amountUsd: roundMoney(Number(row.amountUsd)),
        amountBs: roundMoney(Number(row.amountBs)),
        currency: row.currency === "Bs" ? "Bs" as const : "USD" as const,
        direction: "out" as const,
        method: row.method,
        reference: row.reference,
        timestamp: row.dateTime.getTime(),
      })),
    ].filter((item) => (!category || item.movementType === "web_sale" || item.movementType === "counter_sale") &&
      (!movementType || item.movementType === movementType))
      .sort((a, b) => b.timestamp - a.timestamp);

    const totalsByType = {
      web_sale: Number(webCountRows[0]?.value ?? 0),
      counter_sale: Number(counterCountRows[0]?.value ?? 0),
      cashbook: Number(cashCountRows[0]?.value ?? 0),
      merchant_payout: Number(payoutCountRows[0]?.value ?? 0),
    };
    const total = movementType
      ? (category && (movementType === "cashbook" || movementType === "merchant_payout") ? 0 : totalsByType[movementType])
      : category
        ? totalsByType.web_sale + totalsByType.counter_sale
        : Object.values(totalsByType).reduce((sum, value) => sum + value, 0);
    const pagedItems = items.slice((page - 1) * pageSize, page * pageSize);
    res.json(ListGlobalFinanceMovementsResponse.parse({
      items: pagedItems.map(({ timestamp: _timestamp, ...item }) => item),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    }));
  } catch (error) {
    next(error);
  }
});

export default router;
