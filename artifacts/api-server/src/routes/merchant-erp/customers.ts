import { Router, type IRouter } from "express";
import { and, desc, eq } from "drizzle-orm";
import {
  CreateMerchantCustomerBody,
  CreateMerchantCustomerResponse,
  GetMerchantCustomerParams,
  GetMerchantCustomerResponse,
  ListMerchantCustomersResponse,
  UpdateMerchantCustomerBody,
  UpdateMerchantCustomerParams,
  UpdateMerchantCustomerResponse,
} from "@workspace/api-zod";
import { db, merchantCustomersTable, merchantPosSalesTable } from "@workspace/db";
import { adminLimiter } from "../../middlewares/rateLimiters";
import { requireAuth } from "../auth";
import { getMerchantScope, loadLedgerAccounts, toLedgerAccountResponse } from "./shared";

const router: IRouter = Router();

function customerPayload(input: {
  name: string;
  phone?: string;
  email?: string;
  taxId?: string;
  address?: string;
  notes?: string;
}) {
  return {
    name: input.name.trim(),
    phone: input.phone?.trim() ?? "",
    email: input.email?.trim().toLowerCase() ?? "",
    taxId: input.taxId?.trim() ?? "",
    address: input.address?.trim() ?? "",
    notes: input.notes?.trim() ?? "",
  };
}

async function customersForMerchant(merchantId: string) {
  const [customers, accounts] = await Promise.all([
    db.select().from(merchantCustomersTable)
      .where(eq(merchantCustomersTable.merchantId, merchantId))
      .orderBy(desc(merchantCustomersTable.updatedAt)),
    loadLedgerAccounts({ merchantId, accountType: "receivable" }),
  ]);
  const balances = new Map<string, number>();
  for (const account of accounts) {
    if (account.customerId && account.status === "open") {
      balances.set(account.customerId, (balances.get(account.customerId) ?? 0) + account.balanceUsd);
    }
  }
  return customers.map((customer) => ({
    ...customer,
    openBalanceUsd: Math.round((balances.get(customer.id) ?? 0) * 100) / 100,
    createdAt: customer.createdAt.toISOString(),
    updatedAt: customer.updatedAt.toISOString(),
  }));
}

router.get("/merchant/customers", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  try {
    const response = ListMerchantCustomersResponse.parse(await customersForMerchant(scope.merchantId));
    res.json(response);
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/customers", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = CreateMerchantCustomerBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa los datos del cliente." });
    return;
  }
  try {
    const [created] = await db.insert(merchantCustomersTable).values({
      ...customerPayload(parsed.data),
      merchantId: scope.merchantId,
    }).returning();
    res.status(201).json(CreateMerchantCustomerResponse.parse({
      ...created,
      openBalanceUsd: 0,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    }));
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Ya existe un cliente con ese teléfono en este comercio." });
      return;
    }
    next(error);
  }
});

router.get("/merchant/customers/:customerId", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = GetMerchantCustomerParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "El identificador del cliente no es válido." });
    return;
  }
  try {
    const [customer] = await db.select().from(merchantCustomersTable)
      .where(and(
        eq(merchantCustomersTable.id, params.data.customerId),
        eq(merchantCustomersTable.merchantId, scope.merchantId),
      ))
      .limit(1);
    if (!customer) {
      res.status(404).json({ error: "Cliente no encontrado." });
      return;
    }
    const accounts = await loadLedgerAccounts({
      merchantId: scope.merchantId,
      accountType: "receivable",
      customerId: customer.id,
    });
    const sales = await db.select({
      id: merchantPosSalesTable.id,
      saleNumber: merchantPosSalesTable.saleNumber,
      totalUsd: merchantPosSalesTable.totalUsd,
      amountPaidUsd: merchantPosSalesTable.amountPaidUsd,
      status: merchantPosSalesTable.status,
      createdAt: merchantPosSalesTable.createdAt,
    }).from(merchantPosSalesTable)
      .where(and(
        eq(merchantPosSalesTable.customerId, customer.id),
        eq(merchantPosSalesTable.merchantId, scope.merchantId),
      ))
      .orderBy(desc(merchantPosSalesTable.createdAt))
      .limit(50);
    const openBalanceUsd = accounts
      .filter((account) => account.status === "open")
      .reduce((total, account) => total + account.balanceUsd, 0);
    res.json(GetMerchantCustomerResponse.parse({
      ...customer,
      openBalanceUsd: Math.round(openBalanceUsd * 100) / 100,
      accounts: accounts.map(toLedgerAccountResponse),
      sales: sales.map((sale) => ({
        ...sale,
        totalUsd: Number(sale.totalUsd),
        amountPaidUsd: Number(sale.amountPaidUsd),
        createdAt: sale.createdAt.toISOString(),
      })),
      createdAt: customer.createdAt.toISOString(),
      updatedAt: customer.updatedAt.toISOString(),
    }));
  } catch (error) {
    next(error);
  }
});

router.patch("/merchant/customers/:customerId", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = UpdateMerchantCustomerParams.safeParse(req.params);
  const parsed = UpdateMerchantCustomerBody.strict().safeParse(req.body);
  if (!params.success || !parsed.success) {
    res.status(400).json({ error: "Revisa los datos del cliente." });
    return;
  }
  try {
    const [updated] = await db.update(merchantCustomersTable)
      .set({ ...customerPayload(parsed.data), updatedAt: new Date() })
      .where(and(
        eq(merchantCustomersTable.id, params.data.customerId),
        eq(merchantCustomersTable.merchantId, scope.merchantId),
      ))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Cliente no encontrado." });
      return;
    }
    const accounts = await loadLedgerAccounts({ merchantId: scope.merchantId, accountType: "receivable", customerId: updated.id });
    const openBalanceUsd = accounts.filter((account) => account.status === "open").reduce((total, account) => total + account.balanceUsd, 0);
    res.json(UpdateMerchantCustomerResponse.parse({
      ...updated,
      openBalanceUsd: Math.round(openBalanceUsd * 100) / 100,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    }));
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Ya existe un cliente con ese teléfono en este comercio." });
      return;
    }
    next(error);
  }
});

export default router;
