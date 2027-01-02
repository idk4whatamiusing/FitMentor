import { createFileRoute } from "@tanstack/react-router";
import { AuthScreen } from "@/components/AuthScreen";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/signup")({
  head: () =>
    pageHead({
      title: "Create account — FitMentor",
      description:
        "Create a free FitMentor account for personalized workouts, home-style meal plans, progress tracking, and an AI coach.",
      path: "/signup",
      noindex: true,
    }),
  component: () => <AuthScreen mode="signup" />,
});
