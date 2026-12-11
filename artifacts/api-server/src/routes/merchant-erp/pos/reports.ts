import { Router, type IRouter } from "express";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  ExportMerchantPosReportCsvQueryParams,
  GetMerchantPosReportQueryParams,
  GetMerchantPosReportResponse,
} from "@workspace/api-zod";
import {
  db,
  merchantCashbookEntriesTable,
  merchantPosSaleItemsTable,
  merchantPosSalesTable,
  orderItemsTable,
  ordersTable,
} from "@workspace/db";
import { requireAuth } from "../../auth";
import { getMerchantScope, roundUsd } from "../shared";
import { csvCell, resolveDateRange } from "./shared";

const router: IRouter = Router();
const saleStatuses = ["paid", "preparing", "ready", "shipped", "delivered"];

async function buildReport(merchantId: string, startDate?: string, endDate?: string) {
  const range = resolveDateRange(startDate, endDate);
  if (!range) return null;
  const [webRows, counterRows, costRows, cashRows] = await Promise.all([
    db.select({
      date: sql<string>`to_char(${ordersTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      salesUsd: sql<number>`coalesce(sum(${orderItemsTable.merchantSubtotalUsd}), 0)`,
    })
      .from(orderItemsTable)
      .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
      .where(and(
        eq(orderItemsTable.merchantId, merchantId),
        inArray(ordersTable.status, saleStatuses),
        gte(ordersTable.createdAt, range.start),
        lte(ordersTable.createdAt, range.end),
      ))
      .groupBy(sql`to_char(${ordersTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`),
    db.select({
      date: sql<string>`to_char(${merchantPosSalesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      salesUsd: sql<number>`coalesce(sum(${merchantPosSalesTable.totalUsd}), 0)`,
    })
      .from(merchantPosSalesTable)
      .where(and(
        eq(merchantPosSalesTable.merchantId, merchantId),
        sql`${merchantPosSalesTable.status} <> 'void'`,
        gte(merchantPosSalesTable.createdAt, range.start),
        lte(merchantPosSalesTable.createdAt, range.end),
      ))
      .groupBy(sql`to_char(${merchantPosSalesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`),
    db.select({
      date: sql<string>`to_char(${merchantPosSalesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      costUsd: sql<number>`coalesce(sum(${merchantPosSaleItemsTable.costUsd}), 0)`,
    })
      .from(merchantPosSaleItemsTable)
      .innerJoin(merchantPosSalesTable, eq(merchantPosSaleItemsTable.saleId, merchantPosSalesTable.id))
      .where(and(
        eq(merchantPosSaleItemsTable.merchantId, merchantId),
        eq(merchantPosSalesTable.merchantId, merchantId),
        sql`${merchantPosSalesTable.status} <> 'void'`,
        gte(merchantPosSalesTable.createdAt, range.start),
        lte(merchantPosSalesTable.createdAt, range.end),
      ))
      .groupBy(sql`to_char(${merchantPosSalesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`),
    db.select({
      date: sql<string>`to_char(${merchantCashbookEntriesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
      entryType: merchantCashbookEntriesTable.entryType,
      direction: merchantCashbookEntriesTable.direction,
      amountUsd: sql<number>`coalesce(sum(${merchantCashbookEntriesTable.amountUsd}), 0)`,
    })
      .from(merchantCashbookEntriesTable)
      .where(and(
        eq(merchantCashbookEntriesTable.merchantId, merchantId),
        gte(merchantCashbookEntriesTable.createdAt, range.start),
        lte(merchantCashbookEntriesTable.createdAt, range.end),
      ))
      .groupBy(
        sql`to_char(${merchantCashbookEntriesTable.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
        merchantCashbookEntriesTable.entryType,
        merchantCashbookEntriesTable.direction,
      ),
  ]);

  const daily = new Map<string, {
    date: string;
    webSalesUsd: number;
    counterSalesUsd: number;
    expensesUsd: number;
    cashInUsd: number;
    cashOutUsd: number;
    costUsd: number;
  }>();
  const getDay = (date: string) => {
    let row = daily.get(date);
    if (!row) {
      row = { date, webSalesUsd: 0, counterSalesUsd: 0, expensesUsd: 0, cashInUsd: 0, cashOutUsd: 0, costUsd: 0 };
      daily.set(date, row);
    }
    return row;
  };
  for (const row of webRows) getDay(row.date).webSalesUsd += Number(row.salesUsd);
  for (const row of counterRows) getDay(row.date).counterSalesUsd += Number(row.salesUsd);
  for (const row of costRows) getDay(row.date).costUsd += Number(row.costUsd);
  for (const row of cashRows) {
    const day = getDay(row.date);
    const amount = Number(row.amountUsd);
    if (row.direction === "in") day.cashInUsd += amount;
    if (row.direction === "out") day.cashOutUsd += amount;
    if (row.entryType === "expense") day.expensesUsd += amount;
  }
  const dailyRows = [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)).map((row) => ({
    date: row.date,
    webSalesUsd: roundUsd(row.webSalesUsd),
    counterSalesUsd: roundUsd(row.counterSalesUsd),
    expensesUsd: roundUsd(row.expensesUsd),
    netCashUsd: roundUsd(row.cashInUsd - row.cashOutUsd),
  }));
  const sums = [...daily.values()].reduce((total, row) => ({
    webSalesUsd: total.webSalesUsd + row.webSalesUsd,
    counterSalesUsd: total.counterSalesUsd + row.counterSalesUsd,
    expensesUsd: total.expensesUsd + row.expensesUsd,
    cashInUsd: total.cashInUsd + row.cashInUsd,
    cashOutUsd: total.cashOutUsd + row.cashOutUsd,
    costUsd: total.costUsd + row.costUsd,
  }), { webSalesUsd: 0, counterSalesUsd: 0, expensesUsd: 0, cashInUsd: 0, cashOutUsd: 0, costUsd: 0 });
  return {
    startDate: range.startDate,
    endDate: range.endDate,
    webSalesUsd: roundUsd(sums.webSalesUsd),
    counterSalesUsd: roundUsd(sums.counterSalesUsd),
    totalSalesUsd: roundUsd(sums.webSalesUsd + sums.counterSalesUsd),
    grossProfitUsd: roundUsd(sums.counterSalesUsd - sums.costUsd),
    expensesUsd: roundUsd(sums.expensesUsd),
    cashInUsd: roundUsd(sums.cashInUsd),
    cashOutUsd: roundUsd(sums.cashOutUsd),
    netCashUsd: roundUsd(sums.cashInUsd - sums.cashOutUsd),
    daily: dailyRows,
  };
}

router.get("/merchant/pos/reports", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = GetMerchantPosReportQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Las fechas del reporte no son válidas." });
    return;
  }
  try {
    const report = await buildReport(scope.merchantId, parsed.data.startDate, parsed.data.endDate);
    if (!report) {
      res.status(400).json({ error: "El rango de fechas no es válido o supera 367 días." });
      return;
    }
    res.json(GetMerchantPosReportResponse.parse(report));
  } catch (error) {
    next(error);
  }
});

router.get("/merchant/pos/reports/export", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = ExportMerchantPosReportCsvQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Las fechas del reporte no son válidas." });
    return;
  }
  try {
    const report = await buildReport(scope.merchantId, parsed.data.startDate, parsed.data.endDate);
    if (!report) {
      res.status(400).json({ error: "El rango de fechas no es válido o supera 367 días." });
      return;
    }
    const lines = [
      ["Fecha", "Ventas web USD", "Ventas mostrador USD", "Gastos USD", "Flujo neto USD"].map(csvCell).join(","),
      ...report.daily.map((row) => [
        row.date,
        row.webSalesUsd,
        row.counterSalesUsd,
        row.expensesUsd,
        row.netCashUsd,
      ].map(csvCell).join(",")),
      ["TOTAL", report.webSalesUsd, report.counterSalesUsd, report.expensesUsd, report.netCashUsd].map(csvCell).join(","),
    ];
    res
      .status(200)
      .setHeader("Content-Type", "text/csv; charset=utf-8")
      .setHeader("Content-Disposition", `attachment; filename="ruta44-finanzas-${report.startDate}-${report.endDate}.csv"`)
      .send(`\uFEFF${lines.join("\r\n")}`);
  } catch (error) {
    next(error);
  }
});

export default router;
