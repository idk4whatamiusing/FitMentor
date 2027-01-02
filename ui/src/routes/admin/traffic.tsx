import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { AdminDataContext } from "@/components/admin-context";
import { Flame, TrendingUp } from "lucide-react";
export const Route = createFileRoute("/admin/traffic")({
  head: () => ({ meta: [{ title: "Traffic — Admin" }] }),
  component: TrafficPage,
});

function TrafficPage() {
  const ctx = useContext(AdminDataContext);
  const { overview } = ctx;
  const maxV = Math.max(1, ...overview.activity.map((d) => d.visits ?? 0));
  const maxS = Math.max(1, ...overview.activity.map((d) => d.signups));
  const downloadCsv = () => {
    const rows = [
      ["date", "visits", "signups"],
      ...overview.activity.map((d) => [d.date, d.visits ?? 0, d.signups]),
    ];
    const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "traffic.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <div className="rounded-[2rem] border border-border bg-card p-5">
          <p className="label-micro text-muted-foreground">
            Landing visits ({overview.rangeDays}d)
          </p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">
            {overview.visits.toLocaleString("en-IN")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Counts once per browser session</p>
        </div>
        <div className="rounded-[2rem] border border-border bg-card p-5">
          <p className="label-micro text-muted-foreground">Visit to signup</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">
            {overview.visitSignupPct !== null ? overview.visitSignupPct + "%" : "—"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {overview.deltas.signups.current} signups in range
          </p>
        </div>
        <div className="rounded-[2rem] border border-border bg-card p-5">
          <p className="label-micro text-muted-foreground">New signups ({overview.rangeDays}d)</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">
            {overview.deltas.signups.current}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {overview.deltas.signups.previous} previous period
          </p>
        </div>
      </div>

      <section
        aria-label="Daily visits"
        className="mt-4 rounded-[2rem] border border-border bg-card p-5"
      >
        <div className="flex items-center justify-between">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <TrendingUp className="h-4 w-4 text-orange" /> Daily visits vs signups
          </p>
          <button
            type="button"
            onClick={downloadCsv}
            className="rounded-full border border-border px-3 py-1 text-[11px] font-semibold hover:border-foreground/40"
          >
            Export CSV
          </button>
        </div>
        <div className="mt-4 flex h-28 items-end gap-1">
          {overview.activity.map((d) => (
            <div
              key={d.date}
              className="flex flex-1 flex-col items-center gap-1"
              title={d.date + ": " + (d.visits ?? 0) + " visits, " + d.signups + " signups"}
            >
              <div className="flex w-full items-end justify-center gap-0.5">
                <div
                  className="w-2 rounded-t bg-orange"
                  style={{ height: Math.max(2, ((d.visits ?? 0) / maxV) * 96) }}
                />
                <div
                  className="w-2 rounded-t bg-foreground/70"
                  style={{ height: Math.max(2, (d.signups / maxS) * 96) }}
                />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-2 flex gap-4 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-orange" /> Visits
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-sm bg-foreground/70" /> Signups
          </span>
        </p>
      </section>

      <section
        aria-label="Traffic by source"
        className="mt-4 rounded-[2rem] border border-border bg-card p-5"
      >
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Flame className="h-4 w-4 text-orange" /> By source
        </p>
        {overview.sources.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            No tagged traffic yet — visits arrive with utm_source links.
          </p>
        ) : (
          <div className="mt-3 space-y-1">
            {overview.sources.map((srow) => (
              <div
                key={srow.source}
                className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm hover:bg-secondary"
              >
                <span className="min-w-0 flex-1 truncate font-medium capitalize">
                  {srow.source}
                </span>
                <span className="tabular-nums text-muted-foreground">{srow.visits} visits</span>
                <span className="tabular-nums text-muted-foreground">{srow.signups} signups</span>
                <span className="w-16 text-right font-semibold tabular-nums">
                  {srow.conversionPct !== null ? srow.conversionPct + "%" : "—"}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
