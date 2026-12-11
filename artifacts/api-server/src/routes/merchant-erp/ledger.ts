import { Router, type IRouter } from "express";
import { and, count, desc, eq, sql } from "drizzle-orm";
import {
  AddMerchantLedgerPaymentBody,
  AddMerchantLedgerPaymentParams,
  AddMerchantLedgerPaymentResponse,
  CreateMerchantLedgerAccountBody,
  CreateMerchantLedgerAccountResponse,
  GetMerchantLedgerAccountParams,
  GetMerchantLedgerAccountResponse,
  GetMerchantLedgerSummaryResponse,
  ListMerchantLedgerAccountsQueryParams,
  ListMerchantLedgerAccountsResponse,
} from "@workspace/api-zod";
import {
  db,
  exchangeRatesTable,
  merchantCustomersTable,
  merchantLedgerAccountsTable,
  merchantLedgerPaymentsTable,
  merchantCashbookEntriesTable,
  merchantPosPaymentsTable,
  merchantPosSalesTable,
  merchantSuppliersTable,
} from "@workspace/db";
import { adminLimiter } from "../../middlewares/rateLimiters";
import { requireAuth } from "../auth";
import { getMerchantScope, loadLedgerAccounts, roundUsd } from "./shared";
import { MAX_STORED_AMOUNT } from "./pos/shared";

const router: IRouter = Router();
const today = () => new Date().toISOString().slice(0, 10);

async function accountDetail(merchantId: string, accountId: string) {
  const [account] = await loadLedgerAccounts({ merchantId, accountId });
  if (!account) return null;
  const payments = await db.select().from(merchantLedgerPaymentsTable)
    .where(and(
      eq(merchantLedgerPaymentsTable.accountId, accountId),
      eq(merchantLedgerPaymentsTable.merchantId, merchantId),
    ))
    .orderBy(desc(merchantLedgerPaymentsTable.createdAt));
  return {
    ...account,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
    payments: payments.map((payment) => ({
      id: payment.id,
      accountId: payment.accountId,
      amountUsd: Number(payment.amountUsd),
      amountBs: Number(payment.amountBs),
      exchangeRate: Number(payment.exchangeRate),
      method: payment.method,
      note: payment.note,
      createdAt: payment.createdAt.toISOString(),
    })),
  };
}

router.get("/merchant/ledger/accounts", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = ListMerchantLedgerAccountsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "El filtro de cuentas no es válido." });
    return;
  }
  try {
    const accounts = await loadLedgerAccounts({
      merchantId: scope.merchantId,
      accountType: parsed.data.accountType,
    });
    res.json(ListMerchantLedgerAccountsResponse.parse(accounts.map((account) => ({
      ...account,
      createdAt: account.createdAt.toISOString(),
      updatedAt: account.updatedAt.toISOString(),
    }))));
  } catch (error) {
    next(error);
  }
});

router.get("/merchant/ledger/summary", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  try {
    const rows = await db.select({
      accountType: merchantLedgerAccountsTable.accountType,
      openBalanceUsd: sql<number>`coalesce(sum(${merchantLedgerAccountsTable.totalUsd} - ${merchantLedgerAccountsTable.paidUsd}), 0)`,
      openCount: count(),
    })
      .from(merchantLedgerAccountsTable)
      .where(and(
        eq(merchantLedgerAccountsTable.merchantId, scope.merchantId),
        eq(merchantLedgerAccountsTable.status, "open"),
      ))
      .groupBy(merchantLedgerAccountsTable.accountType);
    const receivables = rows.find((row) => row.accountType === "receivable");
    const payables = rows.find((row) => row.accountType === "payable");
    res.json(GetMerchantLedgerSummaryResponse.parse({
      receivablesUsd: roundUsd(Number(receivables?.openBalanceUsd ?? 0)),
      payablesUsd: roundUsd(Number(payables?.openBalanceUsd ?? 0)),
      openReceivablesCount: Number(receivables?.openCount ?? 0),
      openPayablesCount: Number(payables?.openCount ?? 0),
    }));
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/ledger/accounts", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = CreateMerchantLedgerAccountBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa los datos de la cuenta." });
    return;
  }
  const input = parsed.data;
  const customerId = input.accountType === "receivable" ? input.customerId ?? null : null;
  const supplierId = input.accountType === "payable" ? input.supplierId ?? null : null;
  if (
    (input.accountType === "receivable" && (!customerId || input.supplierId)) ||
    (input.accountType === "payable" && (!supplierId || input.customerId))
  ) {
    res.status(400).json({ error: "Selecciona un cliente para una cuenta por cobrar o un proveedor para una cuenta por pagar." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      if (customerId) {
        const [customer] = await tx.select({ id: merchantCustomersTable.id }).from(merchantCustomersTable)
          .where(and(
            eq(merchantCustomersTable.id, customerId),
            eq(merchantCustomersTable.merchantId, scope.merchantId),
          ))
          .limit(1);
        if (!customer) return { error: "Cliente no encontrado en este comercio.", status: 404 as const };
      }
      if (supplierId) {
        const [supplier] = await tx.select({ id: merchantSuppliersTable.id }).from(merchantSuppliersTable)
          .where(and(
            eq(merchantSuppliersTable.id, supplierId),
            eq(merchantSuppliersTable.merchantId, scope.merchantId),
          ))
          .limit(1);
        if (!supplier) return { error: "Proveedor no encontrado en este comercio.", status: 404 as const };
      }
      const [created] = await tx.insert(merchantLedgerAccountsTable).values({
        merchantId: scope.merchantId,
        accountType: input.accountType,
        customerId,
        supplierId,
        description: input.description.trim(),
        totalUsd: roundUsd(input.totalUsd),
        paidUsd: 0,
        dueDate: input.dueDate ? input.dueDate.toISOString().slice(0, 10) : null,
        status: "open",
      }).returning();
      return { accountId: created.id };
    });
    if (!("accountId" in result)) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (!result.accountId) {
      res.status(500).json({ error: "No se pudo crear la cuenta." });
      return;
    }
    const detail = await accountDetail(scope.merchantId, result.accountId);
    if (!detail) {
      res.status(500).json({ error: "No se pudo cargar la cuenta creada." });
      return;
    }
    res.status(201).json(CreateMerchantLedgerAccountResponse.parse(detail));
  } catch (error) {
    next(error);
  }
});

router.get("/merchant/ledger/accounts/:accountId", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = GetMerchantLedgerAccountParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "El identificador de cuenta no es válido." });
    return;
  }
  try {
    const detail = await accountDetail(scope.merchantId, params.data.accountId);
    if (!detail) {
      res.status(404).json({ error: "Cuenta no encontrada." });
      return;
    }
    res.json(GetMerchantLedgerAccountResponse.parse(detail));
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/ledger/accounts/:accountId/payments", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = AddMerchantLedgerPaymentParams.safeParse(req.params);
  const parsed = AddMerchantLedgerPaymentBody.strict().safeParse(req.body);
  if (!params.success || !parsed.success) {
    res.status(400).json({ error: "Revisa el monto y la moneda del abono." });
    return;
  }
  if ((parsed.data.method === "cash_usd" && parsed.data.currency !== "USD") ||
      (parsed.data.method === "cash_bs" && parsed.data.currency !== "Bs")) {
    res.status(400).json({ error: "El método de pago no corresponde con la moneda seleccionada." });
    return;
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [linkedSale] = await tx.select().from(merchantPosSalesTable)
        .where(and(
          eq(merchantPosSalesTable.ledgerAccountId, params.data.accountId),
          eq(merchantPosSalesTable.merchantId, scope.merchantId),
        ))
        .for("update")
        .limit(1);
      const [account] = await tx.select().from(merchantLedgerAccountsTable)
        .where(and(
          eq(merchantLedgerAccountsTable.id, params.data.accountId),
          eq(merchantLedgerAccountsTable.merchantId, scope.merchantId),
        ))
        .for("update")
        .limit(1);
      if (!account) return { error: "Cuenta no encontrada.", status: 404 as const };
      if (account.status === "paid") return { error: "La cuenta ya está pagada.", status: 409 as const };

      const [rate] = await tx.select({ value: exchangeRatesTable.value }).from(exchangeRatesTable)
        .where(eq(exchangeRatesTable.effectiveDate, today()))
        .limit(1);
      if (!rate || !Number.isFinite(Number(rate.value)) || Number(rate.value) <= 0) {
        return { error: "No hay una tasa vigente registrada para convertir este abono.", status: 503 as const };
      }
      const exchangeRate = Number(rate.value);
      const amountUsd = roundUsd(parsed.data.currency === "USD" ? parsed.data.amount : parsed.data.amount / exchangeRate);
      const amountBs = roundUsd(parsed.data.currency === "Bs" ? parsed.data.amount : parsed.data.amount * exchangeRate);
      if (amountUsd > MAX_STORED_AMOUNT || amountBs > MAX_STORED_AMOUNT) {
        return { error: "El monto supera el límite financiero permitido.", status: 400 as const };
      }
      const remainingUsd = roundUsd(Number(account.totalUsd) - Number(account.paidUsd));
      if (amountUsd <= 0 || amountUsd > remainingUsd) {
        return { error: "El abono debe ser positivo y no puede superar el saldo pendiente.", status: 409 as const };
      }
      if (linkedSale && amountUsd > roundUsd(Number(linkedSale.totalUsd) - Number(linkedSale.amountPaidUsd))) {
        return { error: "El saldo de la venta vinculada no coincide con la cuenta.", status: 409 as const };
      }

      const nextPaidUsd = roundUsd(Number(account.paidUsd) + amountUsd);
      const nextStatus = nextPaidUsd >= Number(account.totalUsd) ? "paid" : "open";
      const [payment] = await tx.insert(merchantLedgerPaymentsTable).values({
        merchantId: scope.merchantId,
        accountId: account.id,
        amountUsd,
        amountBs,
        exchangeRate,
        method: parsed.data.method ?? "other",
        note: parsed.data.note?.trim() ?? "",
        createdBy: scope.userId,
      }).returning();
      await tx.update(merchantLedgerAccountsTable)
        .set({
          paidUsd: nextPaidUsd,
          status: nextStatus,
          updatedAt: new Date(),
        })
        .where(and(
          eq(merchantLedgerAccountsTable.id, account.id),
          eq(merchantLedgerAccountsTable.merchantId, scope.merchantId),
        ));
      let posPaymentId: string | null = null;
      if (linkedSale) {
        const nextSalePaidUsd = roundUsd(Number(linkedSale.amountPaidUsd) + amountUsd);
        const [posPayment] = await tx.insert(merchantPosPaymentsTable).values({
          merchantId: scope.merchantId,
          saleId: linkedSale.id,
          amountUsd,
          amountBs,
          exchangeRate,
          currency: parsed.data.currency,
          method: parsed.data.method ?? "other",
          note: parsed.data.note?.trim() ?? "",
          createdBy: scope.userId,
        }).returning();
        posPaymentId = posPayment.id;
        await tx.update(merchantPosSalesTable)
          .set({
            amountPaidUsd: nextSalePaidUsd,
            status: nextSalePaidUsd >= Number(linkedSale.totalUsd) ? "paid" : "partial",
            updatedAt: new Date(),
          })
          .where(and(
            eq(merchantPosSalesTable.id, linkedSale.id),
            eq(merchantPosSalesTable.merchantId, scope.merchantId),
          ));
      }
      await tx.insert(merchantCashbookEntriesTable).values({
        merchantId: scope.merchantId,
        saleId: linkedSale?.id ?? null,
        posPaymentId,
        ledgerPaymentId: payment.id,
        entryType: "ledger_payment",
        direction: account.accountType === "receivable" ? "in" : "out",
        amountUsd,
        amountBs,
        exchangeRate,
        currency: parsed.data.currency,
        method: parsed.data.method ?? "other",
        note: parsed.data.note?.trim() ?? `Abono de cuenta ${account.id}`,
        createdBy: scope.userId,
      });
      return { accountId: account.id };
    });
    if (!("accountId" in result)) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (!result.accountId) {
      res.status(500).json({ error: "No se pudo aplicar el abono." });
      return;
    }
    const detail = await accountDetail(scope.merchantId, result.accountId);
    if (!detail) {
      res.status(500).json({ error: "No se pudo cargar la cuenta actualizada." });
      return;
    }
    res.status(201).json(AddMerchantLedgerPaymentResponse.parse(detail));
  } catch (error) {
    next(error);
  }
});

export default router;
