import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/nutrition")({
  beforeLoad: () => {
    throw redirect({ to: "/food", replace: true, statusCode: 308 });
  },
});
