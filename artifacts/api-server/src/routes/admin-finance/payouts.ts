import { Router, type IRouter } from "express";
import { and, desc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import {
  CreateGlobalMerchantPayoutBody,
  CreateGlobalMerchantPayoutResponse,
} from "@workspace/api-zod";
import {
  db,
  exchangeRatesTable,
  merchantsTable,
  orderItemsTable,
  ordersTable,
  platformPayoutsTable,
} from "@workspace/db";
import { adminLimiter } from "../../middlewares/rateLimiters";
import { requireAuth } from "../auth";
import {
  MAX_FINANCE_AMOUNT,
  requireSuperAdmin,
  roundMoney,
  settledOrderStatuses,
  utcDate,
} from "./shared";

const router: IRouter = Router();
const effectiveMerchantSubtotalSql = sql<number>`CASE WHEN ${orderItemsTable.merchantSubtotalUsd} = 0 AND ${orderItemsTable.merchantAmountUsd} > 0 THEN ${orderItemsTable.merchantAmountUsd} ELSE ${orderItemsTable.merchantSubtotalUsd} END`;

router.post("/admin/global-finance/payouts", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const admin = requireSuperAdmin(req, res);
  if (!admin) return;
  const parsed = CreateGlobalMerchantPayoutBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa el comercio, monto, método y referencia del pago." });
    return;
  }
  const reference = parsed.data.reference.trim();
  if (reference.length < 3) {
    res.status(400).json({ error: "La referencia debe tener al menos 3 caracteres." });
    return;
  }

  try {
    const result = await db.transaction(async (tx) => {
      const [merchant] = await tx.select({
        id: merchantsTable.id,
        name: merchantsTable.name,
        businessName: merchantsTable.businessName,
      }).from(merchantsTable)
        .where(eq(merchantsTable.id, parsed.data.merchantId))
        .for("update");
      if (!merchant) return { ok: false as const, error: "El comercio seleccionado no existe.", status: 404 as const };

      const [rateRow] = await tx.select({
        value: exchangeRatesTable.value,
      }).from(exchangeRatesTable)
        .where(lte(exchangeRatesTable.effectiveDate, utcDate()))
        .orderBy(desc(exchangeRatesTable.effectiveDate), desc(exchangeRatesTable.createdAt))
        .limit(1);
      const exchangeRate = Number(rateRow?.value ?? 0);
      if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
        return { ok: false as const, error: "No hay una tasa de cambio vigente.", status: 503 as const };
      }

      const amountUsd = roundMoney(parsed.data.currency === "USD" ? parsed.data.amount : parsed.data.amount / exchangeRate);
      const amountBs = roundMoney(parsed.data.currency === "Bs" ? parsed.data.amount : parsed.data.amount * exchangeRate);
      if (amountUsd <= 0 || amountBs <= 0 || amountUsd > MAX_FINANCE_AMOUNT || amountBs > MAX_FINANCE_AMOUNT) {
        return { ok: false as const, error: "El monto supera el límite financiero permitido.", status: 400 as const };
      }

      const [earnedRow] = await tx.select({
        amountUsd: sql<number>`coalesce(sum(${effectiveMerchantSubtotalSql}), 0)`,
      }).from(orderItemsTable)
        .innerJoin(ordersTable, eq(orderItemsTable.orderId, ordersTable.id))
        .where(and(
          eq(orderItemsTable.merchantId, merchant.id),
          inArray(ordersTable.status, [...settledOrderStatuses]),
          isNotNull(orderItemsTable.merchantId),
        ));
      const [payoutRow] = await tx.select({
        amountUsd: sql<number>`coalesce(sum(${platformPayoutsTable.amountUsd}), 0)`,
      }).from(platformPayoutsTable)
        .where(eq(platformPayoutsTable.merchantId, merchant.id));
      const outstandingUsd = roundMoney(Number(earnedRow?.amountUsd ?? 0) - Number(payoutRow?.amountUsd ?? 0));
      if (amountUsd > outstandingUsd) {
        return { ok: false as const, error: `El pago supera el saldo pendiente de ${outstandingUsd.toFixed(2)} USD.`, status: 409 as const };
      }

      const [payout] = await tx.insert(platformPayoutsTable).values({
        merchantId: merchant.id,
        amountUsd,
        amountBs,
        exchangeRate,
        currency: parsed.data.currency,
        method: parsed.data.method,
        reference,
        note: parsed.data.note?.trim() ?? "",
        createdBy: admin.userId,
      }).returning();
      return {
        ok: true as const,
        payout,
        merchantName: merchant.businessName?.trim() || merchant.name,
      };
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (!result.payout) {
      next(new Error("No se pudo guardar el pago del comerciante."));
      return;
    }
    res.status(201).json(CreateGlobalMerchantPayoutResponse.parse({
      ...result.payout,
      merchantName: result.merchantName,
      createdAt: result.payout.createdAt.toISOString(),
    }));
  } catch (error) {
    if ((error as { code?: string })?.code === "23505") {
      res.status(409).json({ error: "Ya existe un pago con esa referencia para este comercio y método." });
      return;
    }
    next(error);
  }
});

export default router;
