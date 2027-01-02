import type { ReactNode } from "react";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { saveThemeMode, type Theme, type ThemeMode } from "@/utils/theme";
import { cn } from "@/utils/cn";
import { SettingsSection, type SectionId } from "./shared";

export function AppearancePane({
  themeMode,
  resolvedTheme,
  onThemeChange,
  onBack,
}: {
  themeMode: ThemeMode;
  resolvedTheme: Theme;
  onThemeChange: (mode: ThemeMode, resolved: Theme) => void;
  onBack: () => void;
}) {
  const sectionShell = (_id: SectionId, title: string, blurb: string, children: ReactNode) => (
    <SettingsSection title={title} blurb={blurb} onBack={onBack}>
      {children}
    </SettingsSection>
  );

  const appearancePane = sectionShell(
    "appearance",
    "Appearance",
    "Light, dark, or follow your device automatically.",
    <div className="rounded-[2rem] border border-border bg-card p-6">
      <p className="text-sm font-medium">Theme</p>
      <div role="radiogroup" aria-label="Theme" className="mt-3 grid grid-cols-3 gap-2">
        {(
          [
            { id: "light", label: "Light", icon: Sun },
            { id: "dark", label: "Dark", icon: Moon },
            { id: "system", label: "System", icon: Monitor },
          ] as { id: ThemeMode; label: string; icon: LucideIcon }[]
        ).map((option) => {
          const Icon = option.icon;
          const selected = themeMode === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onThemeChange(option.id, saveThemeMode(option.id))}
              className={cn(
                "flex flex-col items-center gap-1.5 rounded-2xl border px-3 py-3.5 text-sm font-medium transition-colors",
                selected
                  ? "border-orange bg-orange/5 text-foreground"
                  : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              )}
            >
              <Icon className={cn("h-5 w-5", selected && "text-orange")} />
              {option.label}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        {themeMode === "system"
          ? `Following your device appearance — currently ${resolvedTheme}. It updates automatically when your system theme changes.`
          : "Applies everywhere instantly. Pick System to follow your device automatically."}
      </p>
    </div>,
  );

  return appearancePane;
}
