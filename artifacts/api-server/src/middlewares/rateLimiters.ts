/**
 * @file rateLimiters.ts
 * Layered rate-limiting middleware using express-rate-limit.
 * Defends against DDoS, inventory hoarding, bank reference brute forcing, and admin abuse.
 *
 * Configurable via DISABLE_RATE_LIMIT=true (especially useful for automated test suites or development).
 */

import rateLimit from "express-rate-limit";
import type { Request, Response } from "express";

/**
 * Checks if rate limiting is explicitly disabled via environment configuration.
 * Always active in production unless explicitly opted out with DISABLE_RATE_LIMIT=true.
 */
export const isRateLimitDisabled = (): boolean => {
  return process.env.DISABLE_RATE_LIMIT === "true";
};

/**
 * 1. Global Read Limiter:
 * Up to 180 requests per 15 minutes per IP.
 * Protects catalog browsing, rate lookups, and static queries.
 */
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Demasiadas peticiones desde esta IP. Intenta de nuevo en 15 minutos.",
  },
  skip: (req: Request) => {
    if (isRateLimitDisabled()) return true;
    // Skip health check or internal proxy paths
    return req.path === "/health" || req.path.startsWith("/__clerk");
  },
});

/**
 * 2. Checkout and Payment Limiter:
 * Maximum 10 requests per 15 minutes per IP/authenticated user.
 * Blocks automated inventory hoarding bots and payment reference collision/brute-force attacks.
 */
export const checkoutAndPaymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isRateLimitDisabled(),
  keyGenerator: (req: Request): string => {
    const user = (req as Request & { user?: { id?: string } }).user;
    return user?.id ? `user_${user.id}` : (req.ip || "unknown_ip");
  },
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      error: "Has alcanzado el límite de intentos de compra/pago. Por favor espera 15 minutos antes de intentar de nuevo.",
    });
  },
});

/**
 * 3. Admin Operations Limiter:
 * Maximum 30 requests per 15 minutes for administrative routes (/admin/* and /payment-receiver).
 * Protects privileged actions, merchant creation, user role elevations, and rate changes.
 */
export const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isRateLimitDisabled(),
  message: {
    error: "Demasiadas operaciones administrativas. Intenta de nuevo en 15 minutos.",
  },
});

/**
 * 4. Inventory File Import Limiter:
 * Five imports per 15 minutes per authenticated user or source IP.
 */
export const fileImportLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isRateLimitDisabled(),
  keyGenerator: (req: Request): string => {
    const user = (req as Request & { user?: { id?: string } }).user;
    return user?.id ? `user_${user.id}` : (req.ip || "unknown_ip");
  },
  handler: (_req: Request, res: Response) => {
    res.status(429).json({ error: "Alcanzaste el límite de importaciones. Intenta de nuevo en 15 minutos." });
  },
});

/**
 * 5. Global Finance Export Limiter:
 * Ten report exports per 15 minutes per authenticated superadmin or source IP.
 */
export const financeExportLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isRateLimitDisabled(),
  keyGenerator: (req: Request): string => {
    const user = (req as Request & { user?: { id?: string } }).user;
    return user?.id ? `finance_export_${user.id}` : (req.ip || "unknown_ip");
  },
  handler: (_req: Request, res: Response) => {
    res.status(429).json({ error: "Alcanzaste el límite de exportaciones financieras. Intenta de nuevo en 15 minutos." });
  },
});
