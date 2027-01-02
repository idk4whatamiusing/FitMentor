import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Download, Loader, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Avatar } from "@/components/Avatar";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { exportAccountData, deleteAccount } from "@/utils/oauth";
import { clearSubscription } from "@/utils/subscription";
import { isNative } from "@/utils/platform";
import type { SuggestedUser } from "@/utils/community";
import { inputClass, SettingsSection, type SectionId } from "./shared";

export function PrivacyPane({
  blocked,
  blockedLoading,
  onUnblock,
  onBack,
}: {
  blocked: SuggestedUser[];
  blockedLoading: boolean;
  onUnblock: (person: SuggestedUser) => void | Promise<void>;
  onBack: () => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [exportError, setExportError] = useState("");

  const sectionShell = (_id: SectionId, title: string, blurb: string, children: ReactNode) => (
    <SettingsSection title={title} blurb={blurb} onBack={onBack}>
      {children}
    </SettingsSection>
  );
  const downloadData = async () => {
    if (downloading) return;
    setDownloading(true);
    setExportError("");
    try {
      const result = await exportAccountData();
      if (!result.ok) {
        setExportError(result.error || "Could not export your data");
        toast.error(result.error || "Could not export your data");
        return;
      }
      const blob = new Blob([JSON.stringify(result.data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `fitmentor-data-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("Your data export downloaded");
    } catch {
      setExportError("Could not export your data");
      toast.error("Could not export your data");
    } finally {
      setDownloading(false);
    }
  };

  const confirmDeleteAccount = async () => {
    if (deleteBusy) return;
    if (deleteText.trim() !== "DELETE") {
      setDeleteError("Type DELETE to confirm.");
      return;
    }
    setDeleteBusy(true);
    setDeleteError("");
    try {
      const result = await deleteAccount({ data: { confirm: "DELETE" } });
      if (!result.ok) {
        setDeleteError(result.error || "Could not delete your account");
        return;
      }
      try {
        clearSubscription();
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith("fitmentor.")) localStorage.removeItem(key);
        }
      } catch {
        // storage unavailable
      }
      toast.success("Your account has been deleted");
      window.location.href = isNative() ? "/signin" : "/";
    } catch {
      setDeleteError("Could not delete your account");
    } finally {
      setDeleteBusy(false);
    }
  };

  const privacyPane = sectionShell(
    "privacy",
    "Privacy & your data",
    "Blocked accounts, a complete copy of your data, and account deletion.",
    <>
      <div className="rounded-[2rem] border border-border bg-card p-6">
        <p className="text-sm font-medium">Blocked accounts</p>
        {blockedLoading ? (
          <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
            <Loader className="h-4 w-4 animate-spin text-orange" /> Loading blocked accounts…
          </p>
        ) : blocked.length > 0 ? (
          <div className="mt-3 space-y-1">
            {blocked.map((person) => (
              <div
                key={person.user_id}
                className="flex items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-secondary"
              >
                <Avatar
                  url={person.avatar_url}
                  name={person.name}
                  className="h-9 w-9"
                  textClassName="text-[10px]"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{person.name}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {person.post_count} {person.post_count === 1 ? "post" : "posts"} ·{" "}
                    {person.follower_count} followers
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void onUnblock(person)}
                  className="shrink-0 rounded-full border border-border px-3 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                >
                  Unblock
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            No blocked accounts. Blocking someone hides their posts and comments from you.
          </p>
        )}
      </div>
      <div className="rounded-[2rem] border border-border bg-card p-6">
        <p className="text-sm font-medium">Download your data</p>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          A complete JSON copy of your account: profile, logs, meals, plans, coach history,
          community posts and messages, subscriptions, and links to your uploaded media. Passwords,
          two-factor secrets, recovery codes, and passkeys are never included.
        </p>
        {exportError ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {exportError}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => void downloadData()}
          disabled={downloading}
          className="mt-4 inline-flex items-center gap-2 rounded-full bg-foreground px-4 py-2 text-xs font-semibold text-background disabled:opacity-50"
        >
          {downloading ? (
            <Loader className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {downloading ? "Preparing export…" : "Download data"}
        </button>
      </div>
      <div className="rounded-[2rem] border border-destructive/30 bg-card p-6">
        <p className="text-sm font-medium text-destructive">Delete account</p>
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          Permanently delete your account, profile, logs, plans, coach history, posts, messages, and
          uploaded media. You will be signed out everywhere and this cannot be undone. If you have
          an active paid subscription, cancel it in Plan &amp; billing before deleting your account.
        </p>
        <button
          type="button"
          onClick={() => {
            setDeleteText("");
            setDeleteError("");
            setDeleteOpen(true);
          }}
          className="mt-4 inline-flex items-center gap-2 rounded-full border border-destructive/50 px-4 py-2 text-xs font-semibold text-destructive hover:bg-destructive/10"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete account
        </button>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Read our{" "}
        <Link to="/privacy" className="underline underline-offset-2 hover:text-foreground">
          Privacy Policy
        </Link>{" "}
        and{" "}
        <Link to="/terms" className="underline underline-offset-2 hover:text-foreground">
          Terms of Service
        </Link>
        .
      </p>
      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (deleteBusy) return;
          setDeleteOpen(open);
          if (!open) {
            setDeleteText("");
            setDeleteError("");
          }
        }}
      >
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md rounded-[2rem] p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <DialogTitle className="text-lg font-semibold">Delete your account?</DialogTitle>
              <DialogDescription className="mt-1 text-sm leading-relaxed text-muted-foreground">
                This permanently removes your FitMentor account and personal data. It cannot be
                undone. Type <span className="font-semibold text-foreground">DELETE</span> below to
                confirm.
              </DialogDescription>
            </div>
            <button
              type="button"
              aria-label="Close"
              disabled={deleteBusy}
              onClick={() => setDeleteOpen(false)}
              className="rounded-full p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <label className="mt-4 block">
            <span className="label-micro text-muted-foreground">Confirmation</span>
            <input
              type="text"
              autoComplete="off"
              value={deleteText}
              onChange={(event) => {
                setDeleteText(event.target.value);
                setDeleteError("");
              }}
              placeholder="DELETE"
              disabled={deleteBusy}
              className={`${inputClass} mt-1.5`}
            />
          </label>
          {deleteError ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {deleteError}
            </p>
          ) : null}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={deleteBusy || deleteText.trim() !== "DELETE"}
              onClick={() => void confirmDeleteAccount()}
              className="inline-flex items-center gap-2 rounded-full bg-destructive px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              {deleteBusy ? <Loader className="h-3.5 w-3.5 animate-spin" /> : null}
              {deleteBusy ? "Deleting…" : "Permanently delete"}
            </button>
            <button
              type="button"
              disabled={deleteBusy}
              onClick={() => setDeleteOpen(false)}
              className="rounded-full border border-border px-4 py-2 text-xs font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>,
  );

  return privacyPane;
}
