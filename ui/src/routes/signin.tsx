import { createFileRoute } from "@tanstack/react-router";
import { AuthScreen } from "@/components/AuthScreen";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/signin")({
  head: () =>
    pageHead({
      title: "Sign in — FitMentor",
      description:
        "Sign in to FitMentor to pick up your workouts, meal plans, progress streak, and AI coach.",
      path: "/signin",
      noindex: true,
    }),
  component: () => <AuthScreen mode="signin" />,
});
