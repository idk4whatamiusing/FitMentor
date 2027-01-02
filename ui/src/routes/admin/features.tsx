import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { AdminDataContext } from "@/components/admin-context";
import { Download } from "lucide-react";
import { DeltaChip } from "@/components/admin-ui";
export const Route = createFileRoute("/admin/features")({
  head: () => ({ meta: [{ title: "Features — Admin" }] }),
  component: FeaturesPage,
});

const FEATURE_LABELS: Record<string, string> = {
  chat: "Coach chat",
  meal: "Meal photo check",
  prescription: "Prescription check",
  form: "Form check",
  planner: "Planner generation",
  api: "Internal API",
};

function FeaturesPage() {
  const ctx = useContext(AdminDataContext);
  const { overview } = ctx;
  const aiTotal = overview.aiByFeature.reduce((n: number, f) => n + f.total, 0);
  const downloadCsv = () => {
    const rows = [
      ["feature", "actions", "previous", "changePct"],
      ...overview.aiByFeature.map((f) => [f.feature, f.total, f.previous ?? 0, f.changePct ?? ""]),
    ];
    const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ai-by-feature.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  const actionCards = [
    ["Coach AI actions", overview.aiActionsMonth.toLocaleString("en-IN"), "This month, all tiers"],
    ["DMs sent", overview.productActions.dmSent, "Mutual-follow chats in range"],
    ["Passkeys added", overview.productActions.passkeyAdded, "New enrollments in range"],
    ["2FA enabled", overview.productActions.totpEnabled, "New enrollments in range"],
    ["Comments", overview.productActions.comments, "Community replies in range"],
    ["Quota denials", overview.aiDenialsRange, "Users hitting AI limits in range"],
  ] as const;
  return (
    <>
      <section
        aria-label="AI usage by feature"
        className="mt-6 rounded-[2rem] border border-border bg-card p-5"
      >
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">
            AI usage by feature — last {overview.rangeDays} days
          </p>
          <button
            type="button"
            onClick={downloadCsv}
            className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-[11px] font-semibold hover:border-foreground/40"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
        </div>
        {overview.aiByFeature.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            No AI usage recorded in this range yet.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {overview.aiByFeature.map((f) => (
              <div key={f.feature}>
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium">{FEATURE_LABELS[f.feature] ?? f.feature}</span>
                  <span className="flex items-center gap-2">
                    <span className="tabular-nums text-muted-foreground">
                      {f.total.toLocaleString("en-IN")} ·{" "}
                      {aiTotal > 0 ? Math.round((f.total / aiTotal) * 100) + "%" : "—"}
                    </span>
                    <DeltaChip changePct={f.changePct ?? null} />
                  </span>
                </div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full rounded-full bg-orange"
                    style={{ width: `${aiTotal > 0 ? (f.total / aiTotal) * 100 : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {actionCards.map(([label, value, sub]) => (
          <div key={label} className="rounded-[2rem] border border-border bg-card p-5">
            <p className="label-micro text-muted-foreground">{label}</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{value}</p>
            <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
          </div>
        ))}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <section
          aria-label="Upgrade demand"
          className="rounded-[2rem] border border-border bg-card p-5"
        >
          <p className="text-sm font-semibold">Upgrade demand (gate blocks)</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Times a feature was locked for the user plan in range.
          </p>
          {overview.gateBlocks.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">No locked-feature taps yet.</p>
          ) : (
            <div className="mt-3 space-y-1">
              {overview.gateBlocks.map((g) => (
                <div
                  key={g.feature}
                  className="flex items-center justify-between rounded-xl px-3 py-2 text-sm hover:bg-secondary"
                >
                  <span className="capitalize">{g.feature.replaceAll("_", " ")}</span>
                  <span className="font-semibold tabular-nums">{g.count}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section
          aria-label="Adoption and platforms"
          className="rounded-[2rem] border border-border bg-card p-5"
        >
          <p className="text-sm font-semibold">Adoption &amp; platforms</p>
          <div className="mt-3 space-y-1.5 text-sm">
            <p>
              Passkeys: <span className="font-semibold">{overview.adoption.passkeyUsers}</span>{" "}
              users (
              {overview.adoption.passkeyPct !== null ? overview.adoption.passkeyPct + "%" : "—"})
            </p>
            <p>
              Authenticator 2FA:{" "}
              <span className="font-semibold">{overview.adoption.totpUsers}</span> users (
              {overview.adoption.totpPct !== null ? overview.adoption.totpPct + "%" : "—"})
            </p>
            <p>
              Logins — web: <span className="font-semibold">{overview.platformLogins.web}</span> ·
              app: <span className="font-semibold">{overview.platformLogins.native}</span> ·
              unknown: <span className="font-semibold">{overview.platformLogins.unknown}</span>
            </p>
            <p>
              Median to first workout:{" "}
              <span className="font-semibold">
                {overview.medianDaysToWorkout !== null ? overview.medianDaysToWorkout + "d" : "—"}
              </span>{" "}
              · to first chat:{" "}
              <span className="font-semibold">
                {overview.medianDaysToChat !== null ? overview.medianDaysToChat + "d" : "—"}
              </span>
            </p>
          </div>
          <p className="mt-5 border-t border-border pt-3 text-sm font-semibold">
            Top AI usage this month
          </p>
          {overview.topAiUsers.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">No usage yet.</p>
          ) : (
            <div className="mt-2 space-y-1">
              {overview.topAiUsers.map((u, i: number) => (
                <div
                  key={u.email + i}
                  className="flex items-center gap-3 rounded-xl px-3 py-1.5 text-sm hover:bg-secondary"
                >
                  <span className="w-5 tabular-nums text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {u.name} <span className="text-xs text-muted-foreground">({u.plan})</span>
                  </span>
                  <span className="tabular-nums font-medium">{u.used}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
