import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { AdminDataContext } from "@/components/admin-context";
import { Flame } from "lucide-react";
export const Route = createFileRoute("/admin/community")({
  head: () => ({ meta: [{ title: "Community — Admin" }] }),
  component: CommunityMetricsPage,
});

function CommunityMetricsPage() {
  const ctx = useContext(AdminDataContext);
  const { overview } = ctx;
  const postsInRange = overview.activity.reduce((n: number, d) => n + d.posts, 0);
  const buckets = [
    ["0 days", overview.streakBuckets.zero],
    ["1-6 days", overview.streakBuckets.oneToSix],
    ["7-29 days", overview.streakBuckets.sevenTo29],
    ["30+ days", overview.streakBuckets.thirtyPlus],
  ] as const;
  const maxBucket = Math.max(1, ...buckets.map((b) => b[1]));
  const cards = [
    ["Posts (range)", postsInRange, "Top-level posts in the selected window"],
    ["Comments (range)", overview.productActions.comments, "Replies in the selected window"],
    ["DMs sent (range)", overview.productActions.dmSent, "Mutual-follow messages in range"],
    ["All-time posts", overview.totalPosts, overview.openReports + " open reports"],
  ] as const;
  return (
    <>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(([label, value, sub]) => (
          <div key={label} className="rounded-[2rem] border border-border bg-card p-5">
            <p className="label-micro text-muted-foreground">{label}</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{value}</p>
            <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
          </div>
        ))}
      </div>

      <section
        aria-label="Streak distribution"
        className="mt-4 rounded-[2rem] border border-border bg-card p-5"
      >
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Flame className="h-4 w-4 text-orange" /> Current workout streaks — all real users
        </p>
        <div className="mt-4 space-y-3">
          {buckets.map(([label, count]) => (
            <div key={label}>
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium">{label}</span>
                <span className="tabular-nums text-muted-foreground">{count} users</span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-orange"
                  style={{ width: `${(count / maxBucket) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
