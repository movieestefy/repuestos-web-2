export type RolePrincipal = { role: string } | null | undefined;

export function hasSuperAdminRole(user: RolePrincipal): boolean {
  return user?.role === "SUPER_ADMIN";
}

export function hasPlatformAdminRole(user: RolePrincipal): boolean {
  return user?.role === "admin" || hasSuperAdminRole(user);
}
