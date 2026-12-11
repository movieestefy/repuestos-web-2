export type RolePrincipal = { role: string; merchantId?: string | null } | null | undefined;

export function hasSuperAdminRole(user: RolePrincipal): boolean {
  return user?.role === "SUPER_ADMIN";
}

export function hasPlatformAdminRole(user: RolePrincipal): boolean {
  return user?.role === "admin" || hasSuperAdminRole(user);
}

export function canManageMerchantResource(user: RolePrincipal, merchantId: string): boolean {
  return hasPlatformAdminRole(user) ||
    (user?.role === "merchant" && Boolean(user.merchantId) && user.merchantId === merchantId);
}

export function canViewMerchantFinancials(user: RolePrincipal, merchantId: string): boolean {
  return hasSuperAdminRole(user) ||
    (user?.role === "merchant" && Boolean(user.merchantId) && user.merchantId === merchantId);
}
