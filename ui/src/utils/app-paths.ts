const publicPages = new Set([
  "/",
  "/signin",
  "/signup",
  "/auth/google/callback",
  "/auth/verify",
  "/auth/reset",
  "/auth/second-factor",
  "/privacy",
  "/terms",
]);

const privatePages = new Set([
  "/home",
  "/train",
  "/food",
  "/community",
  "/coach",
  "/profile",
  "/onboarding",
  "/dashboard",
  "/workouts",
  "/nutrition",
  "/tools",
  "/progress",
  "/settings",
]);

function withoutTrailingSlash(pathname: string) {
  return pathname.replace(/\/+$/, "") || "/";
}

export function isPublicPage(pathname: string): boolean {
  return publicPages.has(withoutTrailingSlash(pathname));
}

export function isPrivatePage(pathname: string): boolean {
  const path = withoutTrailingSlash(pathname);
  return (
    privatePages.has(path) ||
    path === "/admin" ||
    path.startsWith("/admin/") ||
    path.startsWith("/exercise/")
  );
}
