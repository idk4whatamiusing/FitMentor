import { useState, type ComponentType } from "react";
import { Loader, Sparkles, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/utils/cn";

type ToolOption = {
  label: string;
  icon: LucideIcon;
  component: ComponentType;
};

export function ToolGroup({
  title,
  tools,
}: {
  title: string;
  tools: readonly [ToolOption, ...ToolOption[]];
}) {
  const [active, setActive] = useState(0);
  const ActiveTool = tools[active].component;

  return (
    <section aria-label={title} className="min-w-0 space-y-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div role="group" aria-label={title} className="flex flex-wrap gap-2">
        {tools.map(({ label, icon: Icon }, index) => (
          <button
            key={label}
            type="button"
            aria-pressed={active === index}
            onClick={() => setActive(index)}
            className={cn(
              "inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold transition-colors",
              active === index
                ? "border-foreground bg-foreground text-background"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4" aria-hidden />
            {label}
          </button>
        ))}
      </div>
      <ActiveTool />
    </section>
  );
}

export function ToolShell({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-[2rem] border border-border bg-card p-6 lg:p-8">
      <h3 className="text-2xl font-semibold tracking-[-0.025em] sm:text-3xl">{title}</h3>
      {description ? (
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{description}</p>
      ) : null}
      <div className="mt-7">{children}</div>
    </section>
  );
}

export function AdviceBox({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="mt-4 whitespace-pre-wrap rounded-2xl border border-border bg-background p-5 text-sm leading-relaxed">
      {text}
    </div>
  );
}

export function AIButton({
  loading,
  onClick,
  children,
}: {
  loading: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button variant="outline" className="mt-4" onClick={onClick} disabled={loading}>
      {loading ? <Loader className="animate-spin" /> : <Sparkles className="text-orange" />}
      {loading ? "Thinking…" : children}
    </Button>
  );
}

export function BigNumber({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="border-t border-border pt-4">
      <p className="label-micro text-muted-foreground">{label}</p>
      <p className="mt-2 text-4xl font-medium tabular-nums tracking-tight">
        {value}
        {unit ? (
          <span className="ml-1 text-xs font-normal text-muted-foreground">{unit}</span>
        ) : null}
      </p>
    </div>
  );
}
