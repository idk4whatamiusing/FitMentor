import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/tools")({
  beforeLoad: () => {
    throw redirect({ to: "/community", replace: true, statusCode: 308 });
  },
});
