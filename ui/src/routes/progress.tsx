import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/progress")({
  beforeLoad: () => {
    throw redirect({ to: "/home", search: { view: "progress" }, replace: true, statusCode: 308 });
  },
});
