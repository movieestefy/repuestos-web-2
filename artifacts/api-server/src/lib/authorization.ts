export type RolePrincipal = {
  role: string;
  merchantId?: string | null;
  canManagePlatformSettings?: boolean | null;
} | null | undefined;

export function hasSuperAdminRole(user: RolePrincipal): boolean {
  return user?.role === "SUPER_ADMIN";
}

export function hasPlatformAdminRole(user: RolePrincipal): boolean {
  return user?.role === "admin" || hasSuperAdminRole(user);
}

export function hasPlatformSettingsAccess(user: RolePrincipal): boolean {
  return hasSuperAdminRole(user) ||
    (user?.role === "admin" && user.canManagePlatformSettings === true);
}

const merchantOrderTransitions: Record<string, readonly string[]> = {
  preparing: ["paid", "preparing"],
  ready: ["preparing", "ready"],
  delivered: ["ready", "delivered"],
};

export function canMerchantChangeOrderStatus(nextStatus: string): boolean {
  return Object.hasOwn(merchantOrderTransitions, nextStatus);
}

export function canMerchantTransitionOrder(currentStatus: string, nextStatus: string): boolean {
  return merchantOrderTransitions[nextStatus]?.includes(currentStatus) ?? false;
}

export function canManageMerchantResource(user: RolePrincipal, merchantId: string): boolean {
  return hasPlatformAdminRole(user) ||
    (user?.role === "merchant" && Boolean(user.merchantId) && user.merchantId === merchantId);
}

export function canViewMerchantFinancials(user: RolePrincipal, merchantId: string): boolean {
  return hasSuperAdminRole(user) ||
    (user?.role === "merchant" && Boolean(user.merchantId) && user.merchantId === merchantId);
}
