export type AuthenticatedMerchant = {
  id: string;
  role: string;
  merchantId: string | null;
};

/** Resolves tenant scope only from the server-authenticated database user. */
export function resolveMerchantScope(user: AuthenticatedMerchant | null | undefined) {
  if (!user || user.role !== "merchant" || !user.merchantId) return null;
  return { merchantId: user.merchantId, userId: user.id };
}
