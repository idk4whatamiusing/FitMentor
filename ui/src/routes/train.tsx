import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/train")({
  beforeLoad: () => {
    throw redirect({ to: "/workouts", replace: true, statusCode: 308 });
  },
});
