import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/profile")({
  beforeLoad: ({ location }) => {
    const checkout = new URLSearchParams(location.searchStr).get("checkout");
    if (checkout === "success") {
      throw redirect({ href: "/home?checkout=success#settings", replace: true });
    }
    throw redirect({ to: "/home", replace: true });
  },
});
