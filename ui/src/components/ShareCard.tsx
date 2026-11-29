import type { ShareCard, ShareCardKind } from "@/utils/community";
import { cn } from "@/utils/cn";

const KIND_LABEL: Record<ShareCardKind, string> = {
  insight: "Insight",
  progress: "Week in review",
  workout: "Session",
  meal: "Fuel",
  coach: "Coach note",
  milestone: "Milestone",
  text: "Note",
};

/**
 * Coach replies arrive as markdown. Share cards keep a plain-text snapshot so
 * a post can never smuggle markup or remote images into the feed.
 */
function plainText(value: string): string {
  return value
    .replace(/```[a-z]*\n?([\s\S]*?)```/gi, (_match, code: string) => code.trim())
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/^\s*>\s?/gm, "")
    .trim();
}

export function ShareCardView({ card, className }: { card: ShareCard; className?: string }) {
  const stats = card.stats?.slice(0, 6) ?? [];

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-[1.5rem] border border-ink/10 bg-cream p-5 text-ink dark:border-border dark:bg-card dark:text-card-foreground",
        className,
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -right-7 -top-7 h-28 w-28 text-ink opacity-[0.06] dark:text-cream"
        style={{
          backgroundImage: "radial-gradient(currentColor 1px, transparent 1px)",
          backgroundSize: "6px 6px",
        }}
      />

      <div className="relative flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/50 dark:text-cream/50">
          <span className="h-1.5 w-1.5 rounded-full bg-orange" />
          {KIND_LABEL[card.kind]}
        </span>
        {card.date ? (
          <span className="text-[10px] uppercase tracking-[0.12em] text-ink/40 dark:text-cream/40">
            {card.date}
          </span>
        ) : null}
      </div>

      <p className="relative mt-4 text-[22px] font-semibold leading-[1.15] tracking-[-0.02em]">
        {card.title}
      </p>
      {card.subtitle ? (
        <p className="relative mt-2 text-sm leading-relaxed text-ink/60 dark:text-cream/60">
          {card.subtitle}
        </p>
      ) : null}

      {stats.length > 0 ? (
        <div
          className={cn(
            "relative mt-4 grid gap-px overflow-hidden rounded-xl border border-ink/10 bg-ink/10 dark:border-cream/15 dark:bg-cream/15",
            stats.length === 2 ? "grid-cols-2" : stats.length === 3 ? "grid-cols-3" : "grid-cols-2",
          )}
        >
          {stats.map((stat) => (
            <div key={stat.label} className="bg-cream px-3 py-2.5 dark:bg-card">
              <p className="text-[9px] uppercase tracking-[0.12em] text-ink/45 dark:text-cream/45">
                {stat.label}
              </p>
              <p className="mt-1 font-dot text-lg leading-none">{stat.value}</p>
            </div>
          ))}
        </div>
      ) : null}

      {card.body ? (
        <p className="relative mt-4 whitespace-pre-wrap text-[13px] leading-relaxed text-ink/75 dark:text-cream/75">
          {plainText(card.body)}
        </p>
      ) : null}

      <div className="relative mt-5 flex items-center justify-between gap-3 border-t border-ink/10 pt-3 dark:border-cream/15">
        <span className="font-wordmark text-[9px] uppercase tracking-[0.08em] text-ink/45 dark:text-cream/45">
          FitMentor
        </span>
        {card.footnote ? (
          <span className="truncate text-[10px] text-ink/40 dark:text-cream/40">
            {card.footnote}
          </span>
        ) : null}
      </div>
    </div>
  );
}
