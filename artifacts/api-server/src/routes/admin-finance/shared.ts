import type { Request, Response } from "express";
import type { RequestWithUser } from "../auth";

export const settledOrderStatuses = ["paid", "preparing", "ready", "shipped", "delivered"] as const;
export const MAX_FINANCE_AMOUNT = 999_999_999_999.99;

export type FinanceRange = {
  startDate: string;
  endDate: string;
  startAt: Date;
  endExclusive: Date;
};

export function requireSuperAdmin(req: Request, res: Response): { userId: string } | null {
  const user = (req as RequestWithUser).user;
  if (!user || user.role !== "SUPER_ADMIN" || !user.isMaster) {
    res.status(403).json({ error: "Acceso reservado para el superadministrador." });
    return null;
  }
  return { userId: user.id };
}

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function resolveFinanceRange(startDate?: string, endDate?: string): FinanceRange | null {
  const today = new Date().toISOString().slice(0, 10);
  const defaultStart = `${today.slice(0, 7)}-01`;
  const start = startDate ?? defaultStart;
  const end = endDate ?? today;
  if (!isValidCalendarDate(start) || !isValidCalendarDate(end) || start > end) return null;

  const startAt = new Date(`${start}T00:00:00.000Z`);
  const endExclusive = new Date(`${end}T00:00:00.000Z`);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
  const days = Math.ceil((endExclusive.getTime() - startAt.getTime()) / 86_400_000);
  if (days > 367) return null;
  return { startDate: start, endDate: end, startAt, endExclusive };
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function utcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function csvCell(value: string | number): string {
  const text = String(value);
  const raw = typeof value === "string" && /^[\u0000-\u0020]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${raw.replaceAll('"', '""')}"`;
}
