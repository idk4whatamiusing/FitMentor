import type { ReactNode } from "react";
import {
  ArrowLeft,
  Bell,
  CreditCard,
  LogOut,
  Palette,
  Shield,
  User,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/utils/cn";

export type SectionId = "profile" | "plan" | "appearance" | "notifications" | "privacy" | "session";

export const SECTIONS: {
  id: SectionId;
  label: string;
  group: string;
  icon: LucideIcon;
  keywords: string;
  blurb: string;
}[] = [
  {
    id: "profile",
    label: "Personal details",
    group: "Account",
    icon: User,
    keywords: "avatar photo name age height weight goal diet budget profile picture",
    blurb: "Your photo, basics and daily targets.",
  },
  {
    id: "plan",
    label: "Plan & billing",
    group: "Account",
    icon: CreditCard,
    keywords: "subscription premium pro elite price upgrade payment polar renew cancel",
    blurb: "Free, Plus, Pro and Max — upgrade or manage your plan.",
  },
  {
    id: "appearance",
    label: "Appearance",
    group: "Preferences",
    icon: Palette,
    keywords: "theme dark light mode",
    blurb: "Light or dark, your call.",
  },
  {
    id: "notifications",
    label: "Notifications",
    group: "Preferences",
    icon: Bell,
    keywords: "replies reshares followers alerts notify",
    blurb: "Choose what pings you inside the app.",
  },
  {
    id: "privacy",
    label: "Privacy & your data",
    group: "Privacy & data",
    icon: Shield,
    keywords: "blocked block download export data privacy",
    blurb: "Blocked accounts and a copy of everything we hold on you.",
  },
  {
    id: "session",
    label: "Session & sign-in",
    group: "Security & session",
    icon: LogOut,
    keywords: "sign out logout forget device account security password change reset email",
    blurb: "Sign-in state and this device.",
  },
];

export const SECTION_IDS = SECTIONS.map((s) => s.id);

export type NotifPrefs = { reply: boolean; reshare: boolean; follow: boolean };

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-6 w-11 shrink-0 rounded-full transition-colors",
        checked ? "bg-orange" : "bg-secondary",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 h-5 w-5 rounded-full bg-cream shadow transition-all",
          checked ? "left-[1.375rem]" : "left-0.5 bg-muted-foreground/60",
        )}
      />
    </button>
  );
}

export const inputClass =
  "h-10 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-orange disabled:opacity-50";
export const labelClass = "label-micro text-muted-foreground";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

export function SettingsSection({
  title,
  blurb,
  onBack,
  children,
}: {
  title: string;
  blurb: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground lg:hidden"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Settings
      </button>
      <h2 className="mt-4 text-xl font-semibold lg:mt-0">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{blurb}</p>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}
