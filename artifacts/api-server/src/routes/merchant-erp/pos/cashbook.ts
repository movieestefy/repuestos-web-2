import { Router, type IRouter } from "express";
import { and, count, desc, eq, gte, lte, sql } from "drizzle-orm";
import {
  CreateMerchantCashbookEntryBody,
  CreateMerchantCashbookEntryResponse,
  ListMerchantCashbookEntriesQueryParams,
  ListMerchantCashbookEntriesResponse,
} from "@workspace/api-zod";
import {
  db,
  exchangeRatesTable,
  merchantCashbookEntriesTable,
} from "@workspace/db";
import { adminLimiter } from "../../../middlewares/rateLimiters";
import { requireAuth } from "../../auth";
import { getMerchantScope, roundUsd } from "../shared";
import { MAX_STORED_AMOUNT, resolveDateRange, utcToday } from "./shared";

const router: IRouter = Router();

function cashbookEntryResponse(entry: typeof merchantCashbookEntriesTable.$inferSelect) {
  return {
    id: entry.id,
    entryType: entry.entryType as "sale_payment" | "ledger_payment" | "expense" | "cash_in" | "cash_out",
    direction: entry.direction as "in" | "out",
    amountUsd: Number(entry.amountUsd),
    amountBs: Number(entry.amountBs),
    exchangeRate: Number(entry.exchangeRate),
    currency: entry.currency as "USD" | "Bs",
    method: entry.method,
    note: entry.note,
    saleId: entry.saleId,
    createdAt: entry.createdAt.toISOString(),
  };
}

router.get("/merchant/pos/cashbook", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = ListMerchantCashbookEntriesQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Los filtros de caja no son válidos." });
    return;
  }
  const range = resolveDateRange(parsed.data.startDate, parsed.data.endDate);
  if (!range) {
    res.status(400).json({ error: "El rango debe ser válido y no puede superar 367 días." });
    return;
  }
  try {
    const filters = [
      eq(merchantCashbookEntriesTable.merchantId, scope.merchantId),
      gte(merchantCashbookEntriesTable.createdAt, range.start),
      lte(merchantCashbookEntriesTable.createdAt, range.end),
    ];
    const page = parsed.data.page ?? 1;
    const pageSize = parsed.data.pageSize ?? 12;
    const [rows, totals, aggregate] = await Promise.all([
      db.select().from(merchantCashbookEntriesTable)
        .where(and(...filters))
        .orderBy(desc(merchantCashbookEntriesTable.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ value: count() }).from(merchantCashbookEntriesTable).where(and(...filters)),
      db.select({
        cashInUsd: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'in' then ${merchantCashbookEntriesTable.amountUsd} else 0 end), 0)`,
        cashOutUsd: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'out' then ${merchantCashbookEntriesTable.amountUsd} else 0 end), 0)`,
        cashInBs: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'in' then ${merchantCashbookEntriesTable.amountBs} else 0 end), 0)`,
        cashOutBs: sql<number>`coalesce(sum(case when ${merchantCashbookEntriesTable.direction} = 'out' then ${merchantCashbookEntriesTable.amountBs} else 0 end), 0)`,
      }).from(merchantCashbookEntriesTable).where(and(...filters)),
    ]);
    const totalsRow = aggregate[0];
    const cashInUsd = Number(totalsRow?.cashInUsd ?? 0);
    const cashOutUsd = Number(totalsRow?.cashOutUsd ?? 0);
    const cashInBs = Number(totalsRow?.cashInBs ?? 0);
    const cashOutBs = Number(totalsRow?.cashOutBs ?? 0);
    res.json(ListMerchantCashbookEntriesResponse.parse({
      items: rows.map(cashbookEntryResponse),
      page,
      pageSize,
      total: Number(totals[0]?.value ?? 0),
      totalPages: Math.max(1, Math.ceil(Number(totals[0]?.value ?? 0) / pageSize)),
      summary: {
        cashInUsd: roundUsd(cashInUsd),
        cashOutUsd: roundUsd(cashOutUsd),
        netCashUsd: roundUsd(cashInUsd - cashOutUsd),
        cashInBs: roundUsd(cashInBs),
        cashOutBs: roundUsd(cashOutBs),
        netCashBs: roundUsd(cashInBs - cashOutBs),
      },
    }));
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/pos/cashbook/entries", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = CreateMerchantCashbookEntryBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa el tipo, monto, moneda y descripción del movimiento." });
    return;
  }
  if ((parsed.data.method === "cash_usd" && parsed.data.currency !== "USD") ||
      (parsed.data.method === "cash_bs" && parsed.data.currency !== "Bs")) {
    res.status(400).json({ error: "El método de pago no corresponde con la moneda seleccionada." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '4s'`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${scope.merchantId}:${parsed.data.idempotencyKey}`}, 0))`);
      const [existing] = await tx.select().from(merchantCashbookEntriesTable)
        .where(and(
          eq(merchantCashbookEntriesTable.merchantId, scope.merchantId),
          eq(merchantCashbookEntriesTable.idempotencyKey, parsed.data.idempotencyKey),
        ))
        .limit(1);
      if (existing) return { entry: existing, created: false };
      const [rateRow] = await tx.select({ value: exchangeRatesTable.value }).from(exchangeRatesTable)
        .where(eq(exchangeRatesTable.effectiveDate, utcToday()))
        .limit(1);
      if (!rateRow || Number(rateRow.value) <= 0) {
        return { error: "No hay una tasa del día válida para registrar el movimiento.", status: 503 as const };
      }
      const exchangeRate = Number(rateRow.value);
      const amountUsd = roundUsd(parsed.data.currency === "USD" ? parsed.data.amount : parsed.data.amount / exchangeRate);
      const amountBs = roundUsd(parsed.data.currency === "Bs" ? parsed.data.amount : parsed.data.amount * exchangeRate);
      if (amountUsd > MAX_STORED_AMOUNT || amountBs > MAX_STORED_AMOUNT) {
        return { error: "El monto supera el límite financiero permitido.", status: 400 as const };
      }
      const direction = parsed.data.entryType === "cash_in" ? "in" : "out";
      const [entry] = await tx.insert(merchantCashbookEntriesTable).values({
        merchantId: scope.merchantId,
        entryType: parsed.data.entryType,
        direction,
        amountUsd,
        amountBs,
        exchangeRate,
        currency: parsed.data.currency,
        method: parsed.data.method ?? "other",
        note: parsed.data.note.trim(),
        idempotencyKey: parsed.data.idempotencyKey,
        createdBy: scope.userId,
      }).returning();
      return { entry, created: true };
    });
    if (!("entry" in result) || !result.entry) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(result.created ? 201 : 200).json(CreateMerchantCashbookEntryResponse.parse(cashbookEntryResponse(result.entry)));
  } catch (error) {
    next(error);
  }
});

export default router;
