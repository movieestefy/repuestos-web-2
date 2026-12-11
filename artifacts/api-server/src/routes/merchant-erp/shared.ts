import type { Request, Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import {
  db,
  merchantCustomersTable,
  merchantLedgerAccountsTable,
  merchantSuppliersTable,
} from "@workspace/db";
import type { RequestWithUser } from "../auth";
import { resolveMerchantScope } from "../../lib/merchantScope";

export type MerchantScope = { merchantId: string; userId: string };

export function getMerchantScope(req: Request, res: Response): MerchantScope | null {
  const user = (req as RequestWithUser).user;
  const scope = resolveMerchantScope(user);
  if (!scope) {
    res.status(403).json({ error: "Esta función está disponible para comerciantes con una tienda asignada." });
    return null;
  }
  return scope;
}

export function roundUsd(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export type LedgerAccountView = {
  id: string;
  merchantId: string;
  accountType: "receivable" | "payable";
  customerId: string | null;
  supplierId: string | null;
  partyName: string;
  description: string;
  totalUsd: number;
  paidUsd: number;
  balanceUsd: number;
  dueDate: string | null;
  status: "open" | "paid";
  createdAt: Date;
  updatedAt: Date;
};

export async function loadLedgerAccounts(input: {
  merchantId: string;
  accountId?: string;
  accountType?: "receivable" | "payable";
  customerId?: string;
  supplierId?: string;
}): Promise<LedgerAccountView[]> {
  const filters = [eq(merchantLedgerAccountsTable.merchantId, input.merchantId)];
  if (input.accountId) filters.push(eq(merchantLedgerAccountsTable.id, input.accountId));
  if (input.accountType) filters.push(eq(merchantLedgerAccountsTable.accountType, input.accountType));
  if (input.customerId) filters.push(eq(merchantLedgerAccountsTable.customerId, input.customerId));
  if (input.supplierId) filters.push(eq(merchantLedgerAccountsTable.supplierId, input.supplierId));

  const rows = await db
    .select({
      account: merchantLedgerAccountsTable,
      customerName: merchantCustomersTable.name,
      supplierName: merchantSuppliersTable.name,
    })
    .from(merchantLedgerAccountsTable)
    .leftJoin(
      merchantCustomersTable,
      and(
        eq(merchantCustomersTable.id, merchantLedgerAccountsTable.customerId),
        eq(merchantCustomersTable.merchantId, input.merchantId),
      ),
    )
    .leftJoin(
      merchantSuppliersTable,
      and(
        eq(merchantSuppliersTable.id, merchantLedgerAccountsTable.supplierId),
        eq(merchantSuppliersTable.merchantId, input.merchantId),
      ),
    )
    .where(and(...filters))
    .orderBy(desc(merchantLedgerAccountsTable.createdAt));

  return rows.map(({ account, customerName, supplierName }) => ({
    ...account,
    accountType: account.accountType === "payable" ? "payable" as const : "receivable" as const,
    status: account.status === "paid" ? "paid" as const : "open" as const,
    partyName: customerName ?? supplierName ?? "",
    totalUsd: Number(account.totalUsd),
    paidUsd: Number(account.paidUsd),
    balanceUsd: roundUsd(Number(account.totalUsd) - Number(account.paidUsd)),
  }));
}

export function toLedgerAccountResponse(account: LedgerAccountView) {
  return {
    ...account,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

export function findUuidParam(req: Request, key: string): string | null {
  const raw = req.params[key];
  return typeof raw === "string" ? raw : null;
}
