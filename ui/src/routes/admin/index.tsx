import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/admin/")({
  // "/admin" alone has no leaf of its own — land on the overview tab.
  beforeLoad: () => {
    throw redirect({ to: "/admin/overview", replace: true });
  },
  component: () => null,
});
