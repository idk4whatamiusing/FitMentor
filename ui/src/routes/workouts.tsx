import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/workouts")({
  beforeLoad: () => {
    throw redirect({ to: "/train", replace: true, statusCode: 308 });
  },
});
