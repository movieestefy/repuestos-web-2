import { Router, type IRouter } from "express";
import { and, desc, eq } from "drizzle-orm";
import {
  CreateMerchantSupplierBody,
  CreateMerchantSupplierResponse,
  GetMerchantSupplierParams,
  GetMerchantSupplierResponse,
  ListMerchantSuppliersResponse,
  UpdateMerchantSupplierBody,
  UpdateMerchantSupplierParams,
  UpdateMerchantSupplierResponse,
} from "@workspace/api-zod";
import { db, merchantSuppliersTable } from "@workspace/db";
import { adminLimiter } from "../../middlewares/rateLimiters";
import { requireAuth } from "../auth";
import { getMerchantScope, loadLedgerAccounts, toLedgerAccountResponse } from "./shared";

const router: IRouter = Router();

function supplierPayload(input: {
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

async function suppliersForMerchant(merchantId: string) {
  const [suppliers, accounts] = await Promise.all([
    db.select().from(merchantSuppliersTable)
      .where(eq(merchantSuppliersTable.merchantId, merchantId))
      .orderBy(desc(merchantSuppliersTable.updatedAt)),
    loadLedgerAccounts({ merchantId, accountType: "payable" }),
  ]);
  const balances = new Map<string, number>();
  for (const account of accounts) {
    if (account.supplierId && account.status === "open") {
      balances.set(account.supplierId, (balances.get(account.supplierId) ?? 0) + account.balanceUsd);
    }
  }
  return suppliers.map((supplier) => ({
    ...supplier,
    openBalanceUsd: Math.round((balances.get(supplier.id) ?? 0) * 100) / 100,
    createdAt: supplier.createdAt.toISOString(),
    updatedAt: supplier.updatedAt.toISOString(),
  }));
}

router.get("/merchant/suppliers", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  try {
    res.json(ListMerchantSuppliersResponse.parse(await suppliersForMerchant(scope.merchantId)));
  } catch (error) {
    next(error);
  }
});

router.post("/merchant/suppliers", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const parsed = CreateMerchantSupplierBody.strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Revisa los datos del proveedor." });
    return;
  }
  try {
    const [created] = await db.insert(merchantSuppliersTable).values({
      ...supplierPayload(parsed.data),
      merchantId: scope.merchantId,
    }).returning();
    res.status(201).json(CreateMerchantSupplierResponse.parse({
      ...created,
      openBalanceUsd: 0,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    }));
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Ya existe un proveedor con ese teléfono en este comercio." });
      return;
    }
    next(error);
  }
});

router.get("/merchant/suppliers/:supplierId", requireAuth, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = GetMerchantSupplierParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "El identificador del proveedor no es válido." });
    return;
  }
  try {
    const [supplier] = await db.select().from(merchantSuppliersTable)
      .where(and(
        eq(merchantSuppliersTable.id, params.data.supplierId),
        eq(merchantSuppliersTable.merchantId, scope.merchantId),
      ))
      .limit(1);
    if (!supplier) {
      res.status(404).json({ error: "Proveedor no encontrado." });
      return;
    }
    const accounts = await loadLedgerAccounts({
      merchantId: scope.merchantId,
      accountType: "payable",
      supplierId: supplier.id,
    });
    const openBalanceUsd = accounts
      .filter((account) => account.status === "open")
      .reduce((total, account) => total + account.balanceUsd, 0);
    res.json(GetMerchantSupplierResponse.parse({
      ...supplier,
      openBalanceUsd: Math.round(openBalanceUsd * 100) / 100,
      accounts: accounts.map(toLedgerAccountResponse),
      createdAt: supplier.createdAt.toISOString(),
      updatedAt: supplier.updatedAt.toISOString(),
    }));
  } catch (error) {
    next(error);
  }
});

router.patch("/merchant/suppliers/:supplierId", requireAuth, adminLimiter, async (req, res, next): Promise<void> => {
  const scope = getMerchantScope(req, res);
  if (!scope) return;
  const params = UpdateMerchantSupplierParams.safeParse(req.params);
  const parsed = UpdateMerchantSupplierBody.strict().safeParse(req.body);
  if (!params.success || !parsed.success) {
    res.status(400).json({ error: "Revisa los datos del proveedor." });
    return;
  }
  try {
    const [updated] = await db.update(merchantSuppliersTable)
      .set({ ...supplierPayload(parsed.data), updatedAt: new Date() })
      .where(and(
        eq(merchantSuppliersTable.id, params.data.supplierId),
        eq(merchantSuppliersTable.merchantId, scope.merchantId),
      ))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Proveedor no encontrado." });
      return;
    }
    const accounts = await loadLedgerAccounts({ merchantId: scope.merchantId, accountType: "payable", supplierId: updated.id });
    const openBalanceUsd = accounts.filter((account) => account.status === "open").reduce((total, account) => total + account.balanceUsd, 0);
    res.json(UpdateMerchantSupplierResponse.parse({
      ...updated,
      openBalanceUsd: Math.round(openBalanceUsd * 100) / 100,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    }));
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Ya existe un proveedor con ese teléfono en este comercio." });
      return;
    }
    next(error);
  }
});

export default router;
