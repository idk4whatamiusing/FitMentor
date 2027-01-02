import type { ReactNode } from "react";
import { SettingsSection, Toggle, type NotifPrefs, type SectionId } from "./shared";

export function NotificationsPane({
  prefs,
  onToggle,
  onBack,
}: {
  prefs: NotifPrefs;
  onToggle: (key: keyof NotifPrefs) => void;
  onBack: () => void;
}) {
  const sectionShell = (_id: SectionId, title: string, blurb: string, children: ReactNode) => (
    <SettingsSection title={title} blurb={blurb} onBack={onBack}>
      {children}
    </SettingsSection>
  );

  const notificationsPane = sectionShell(
    "notifications",
    "Notifications",
    "Choose what pings you inside the app. Changes apply immediately.",
    <div className="divide-y divide-border rounded-[2rem] border border-border bg-card px-6">
      {(
        [
          ["reply", "Replies", "When someone replies to your post or comment."],
          ["reshare", "Reshares", "When someone reshares your post."],
          ["follow", "New followers", "When someone starts following you."],
        ] as [keyof NotifPrefs, string, string][]
      ).map(([key, label, description]) => (
        <div key={key} className="flex items-center justify-between gap-4 py-4">
          <div>
            <p className="text-sm font-medium">{label}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          </div>
          <Toggle label={label} checked={prefs[key]} onChange={() => onToggle(key)} />
        </div>
      ))}
    </div>,
  );

  return notificationsPane;
}
