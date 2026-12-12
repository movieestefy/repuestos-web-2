import { Router, type IRouter, type RequestHandler, type Request } from "express";
import { getAuth, createClerkClient } from "@clerk/express";
import { db, usersTable } from "@workspace/db";
import { GetCurrentUserResponse } from "@workspace/api-zod";
import { eq } from "drizzle-orm";
import { logger } from "../lib/logger";

export const SUPER_ADMIN_EMAIL = "alexaelperdomo1809@gmail.com";
export const LEGACY_ADMIN_EMAIL = "alexaelperdomo2410@gmail.com";
export const SUPER_ADMIN_ROLE = "SUPER_ADMIN";

const clerkSecretKey = process.env.CLERK_SECRET_KEY;
if (!clerkSecretKey) {
  throw new Error("CLERK_SECRET_KEY must be configured on the server.");
}
export const clerk = createClerkClient({ secretKey: clerkSecretKey });

/**
 * Public Clerk metadata is informational only; API authorization never reads it.
 */
export async function syncClerkPublicMetadata(
  userId: string,
  clerkMetadata?: { role?: string; merchantId?: string | null }
): Promise<void> {
  if (clerkMetadata) {
    try {
      await clerk.users.updateUserMetadata(userId, {
        publicMetadata: clerkMetadata,
      });
    } catch {
      logger.warn("Could not sync non-authoritative public Clerk metadata");
    }
  }
}

/** Retrieves identity details directly from Clerk's server API. */
async function getClerkUserData(
  userId: string,
  claims?: { name?: string }
): Promise<{ email: string; name: string; verified: boolean }> {
  const clerkUser = await clerk.users.getUser(userId);
  const primaryEmail = clerkUser.primaryEmailAddress;
  const firstName = clerkUser.firstName?.trim() ?? "";
  const lastName = clerkUser.lastName?.trim() ?? "";

  return {
    email: primaryEmail?.emailAddress ?? `cliente+${userId}@repuestos.local`,
    name: [firstName, lastName].filter(Boolean).join(" ") || clerkUser.username || claims?.name || "Cliente",
    verified: primaryEmail?.verification?.status === "verified",
  };
}

/** Resolves the Clerk session identity to the local PostgreSQL role mapping. */
async function resolveUser(auth: ReturnType<typeof getAuth> | null) {
  if (!auth?.userId) return null;
  const userId = auth.userId;

  const claims = auth.sessionClaims as { name?: string } | undefined;
  const { email, name, verified } = await getClerkUserData(userId, claims);
  const normalizedEmail = email.trim().toLowerCase();
  const isSuperAdmin = verified && normalizedEmail === SUPER_ADMIN_EMAIL;

  const [existing] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);

  if (existing) {
    const isLegacyAdmin = normalizedEmail === LEGACY_ADMIN_EMAIL;
    const shouldRevokeElevatedRole = !isSuperAdmin && (existing.role === SUPER_ADMIN_ROLE || existing.isMaster);
    const role = isSuperAdmin
      ? SUPER_ADMIN_ROLE
      : isLegacyAdmin || shouldRevokeElevatedRole
        ? (existing.role === "merchant" ? "merchant" : "customer")
        : existing.role;
    const isMaster = isSuperAdmin;

    if (existing.email !== email || existing.name !== name || existing.role !== role || existing.isMaster !== isMaster) {
      const [updated] = await db
        .update(usersTable)
        .set({ email, name, role, isMaster })
        .where(eq(usersTable.id, userId))
        .returning();
      return updated;
    }
    return existing;
  }

  // Keep Clerk IDs stable because historical orders and ratings may refer to them.
  const [created] = await db
    .insert(usersTable)
    .values({
      id: userId,
      email,
      name,
      role: isSuperAdmin ? SUPER_ADMIN_ROLE : "customer",
      isMaster: isSuperAdmin,
    })
    .returning();

  return created;
}

function safeGetAuth(req: Request) {
  try {
    return getAuth(req);
  } catch {
    return null;
  }
}

export const optionalUser: RequestHandler = async (req, res, next) => {
  const auth = safeGetAuth(req);
  try {
    (req as RequestWithUser).user = await resolveUser(auth);
    next();
  } catch {
    res.status(503).json({
      error: "IdentityVerificationUnavailable",
      message: "No se pudo verificar la identidad.",
    });
  }
};

export const requireAuth: RequestHandler = async (req, res, next) => {
  let auth: any = null;
  try {
    auth = safeGetAuth(req);
  } catch {
    res.status(401).json({ error: "TokenExpired", message: "Sesión expirada" });
    return;
  }
  if (!auth?.userId) {
    res.status(401).json({ error: "TokenExpired", message: "Sesión expirada" });
    return;
  }
  try {
    const user = await resolveUser(auth);
    if (!user) {
      res.status(401).json({ error: "TokenExpired", message: "Sesión expirada" });
      return;
    }
    (req as RequestWithUser).user = user;
    next();
  } catch {
    logger.warn("Could not resolve authenticated Clerk identity");
    res.status(503).json({ error: "IdentityVerificationUnavailable", message: "No se pudo verificar la identidad." });
  }
};

export type RequestWithUser = Request & {
  user?: typeof usersTable.$inferSelect | null;
};

const router: IRouter = Router();

router.get("/auth/me", optionalUser, (req, res) => {
  const user = (req as RequestWithUser).user;
  if (!user) {
    res.json(GetCurrentUserResponse.parse(null));
    return;
  }
  res.json(GetCurrentUserResponse.parse({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isMaster: user.role === SUPER_ADMIN_ROLE,
    canManagePlatformSettings:
      user.role === SUPER_ADMIN_ROLE ||
      (user.role === "admin" && user.canManagePlatformSettings),
    merchantId: user.merchantId,
  }));
});

export default router;