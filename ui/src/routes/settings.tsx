import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  Bell,
  Camera,
  ChevronRight,
  CreditCard,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader,
  LogOut,
  Check,
  Fingerprint,
  Monitor,
  Moon,
  Pencil,
  Palette,
  Search,
  Shield,
  Shuffle,
  Sun,
  Trash2,
  User,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { MobileShell } from "@/components/MobileShell";
import { AVATAR_COLORS, Avatar, GeneratedAvatarSvg } from "@/components/Avatar";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  loadThemeMode,
  resolveTheme,
  saveThemeMode,
  type Theme,
  type ThemeMode,
} from "@/utils/theme";
import { PaywallDialog, clearPlanIntent, validPaidTier } from "@/components/Paywall";
import { cn } from "@/utils/cn";
import {
  useAuth,
  forgetDevice,
  setUserPassword,
  fetchTotpStatus,
  setupTotp,
  enableTotp,
  disableTotp,
  fetchPasskeys,
  beginPasskeyRegistration,
  finishPasskeyRegistration,
  deletePasskey,
  exportAccountData,
  deleteAccount,
  type PasskeyMeta,
} from "@/utils/oauth";
import {
  createPasskeyFromOptions,
  friendlyPasskeyError,
  passkeysSupported,
} from "@/utils/passkey";
import { isNative } from "@/utils/platform";
import { QRCode } from "react-qr-code";
import { useProfile, calcTargets, saveProfile, GOAL_LABEL } from "@/utils/profile";
import type { Profile } from "@fitmentor/shared";
import {
  loadSubscription,
  saveSubscription,
  clearSubscription,
  getPlanName,
  type PlanTier,
  type Subscription,
} from "@/utils/subscription";
import {
  syncProfile,
  fetchSubscription,
  requestAvatarUpload,
  saveAvatar,
  removeAvatar,
} from "@/services/sync";
import { prepareAvatarImage, uploadAvatarNative } from "@/utils/avatar";
import { isPlayBuild } from "@/utils/distribution";
import type { SuggestedUser } from "@/utils/community";

export const Route = createFileRoute("/settings")({
  head: () => ({ meta: [{ title: "Settings — FitMentor" }] }),
  component: SettingsPage,
});

type SectionId = "profile" | "plan" | "appearance" | "notifications" | "privacy" | "session";

const SECTIONS: {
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

const SECTION_IDS = SECTIONS.map((s) => s.id);

type NotifPrefs = { reply: boolean; reshare: boolean; follow: boolean };

function Toggle({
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

const inputClass =
  "h-10 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-orange disabled:opacity-50";
const labelClass = "label-micro text-muted-foreground";

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

function SettingsPage() {
  const authUser = useAuth();
  const userId = authUser?.sub ?? "";
  const hash = useLocation({ select: (location) => location.hash });
  const { profile, loading: profileLoading } = useProfile();
  const saveProfileServer = useServerFn(syncProfile);
  const getSubServer = useServerFn(fetchSubscription);
  const requestAvatarServer = useServerFn(requestAvatarUpload);
  const saveAvatarServer = useServerFn(saveAvatar);
  const removeAvatarServer = useServerFn(removeAvatar);

  const [section, setSection] = useState<SectionId | null>(null);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Profile | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [avatarSheetOpen, setAvatarSheetOpen] = useState(false);
  const [genStyle, setGenStyle] = useState<"initials" | "illustration">("initials");
  const [genColor, setGenColor] = useState<string>("orange");
  const [genSeed, setGenSeed] = useState<string>("aurora");
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [sub, setSub] = useState<Subscription | null>(() => loadSubscription());
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [paywallTier, setPaywallTier] = useState<PlanTier | null>(null);
  const [prefs, setPrefs] = useState<NotifPrefs>({ reply: true, reshare: true, follow: true });
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [resolvedTheme, setResolvedTheme] = useState<Theme>("dark");

  useEffect(() => {
    const mode = loadThemeMode();
    setThemeMode(mode);
    setResolvedTheme(resolveTheme(mode));
    const onTheme = (event: Event) => {
      const detail = (event as CustomEvent<{ mode: ThemeMode; resolved: Theme }>).detail;
      if (detail) {
        setThemeMode(detail.mode);
        setResolvedTheme(detail.resolved);
      }
    };
    window.addEventListener("fitmentor:theme", onTheme);
    return () => window.removeEventListener("fitmentor:theme", onTheme);
  }, []);
  const [blocked, setBlocked] = useState<SuggestedUser[]>([]);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwShow, setPwShow] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState("");
  const [pwDone, setPwDone] = useState(false);
  const [totpOn, setTotpOn] = useState<boolean | null>(null);
  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpError, setTotpError] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableCode, setDisableCode] = useState("");
  const [disableUseRecovery, setDisableUseRecovery] = useState(false);
  const [passkeys, setPasskeys] = useState<PasskeyMeta[] | null>(null);
  const [pkBusy, setPkBusy] = useState(false);
  const [canPasskey, setCanPasskey] = useState(false);
  const [bioOn, setBioOn] = useState(false);
  useEffect(() => {
    setCanPasskey(passkeysSupported());
    try {
      setBioOn(localStorage.getItem("fitmentor.biometricUnlock") === "1");
    } catch {
      // storage unavailable
    }
    fetchPasskeys()
      .then((r) => setPasskeys(r.passkeys))
      .catch(() => setPasskeys([]));
  }, []);
  const addPasskey = async () => {
    setPkBusy(true);
    try {
      const begin: any = await beginPasskeyRegistration();
      if (!begin?.ok) throw new Error(begin?.error ?? "Could not start passkey setup");
      const credential = await createPasskeyFromOptions(begin.options);
      const finish: any = await finishPasskeyRegistration({
        data: { pendingId: begin.pendingId, credential },
      });
      if (!finish?.ok) throw new Error(finish?.error ?? "Passkey could not be saved");
      setPasskeys(finish.passkeys);
      toast.success("Passkey added");
    } catch (e) {
      toast.error(friendlyPasskeyError(e));
    } finally {
      setPkBusy(false);
    }
  };
  const removePasskey = async (id: string) => {
    setPkBusy(true);
    try {
      const r: any = await deletePasskey({ data: { id } });
      if (r?.ok) {
        setPasskeys(r.passkeys);
        toast.success("Passkey removed");
      } else {
        toast.error(r?.error ?? "Could not remove passkey");
      }
    } catch {
      toast.error("Could not remove passkey");
    } finally {
      setPkBusy(false);
    }
  };
  const toggleBiometric = async () => {
    setPkBusy(true);
    try {
      const { BiometricAuth } = await import("@aparajita/capacitor-biometric-auth");
      const avail = await BiometricAuth.checkBiometry();
      if (!avail.isAvailable) {
        toast.error("Biometrics aren't available on this device");
        return;
      }
      if (bioOn) {
        await BiometricAuth.authenticate({ reason: "Turn off biometric unlock for FitMentor" });
        localStorage.removeItem("fitmentor.biometricUnlock");
        setBioOn(false);
        toast.success("Biometric unlock turned off");
      } else {
        await BiometricAuth.authenticate({ reason: "Enable biometric unlock for FitMentor" });
        localStorage.setItem("fitmentor.biometricUnlock", "1");
        setBioOn(true);
        toast.success("Biometric unlock on");
      }
    } catch {
      toast.error("Biometric check didn't pass");
    } finally {
      setPkBusy(false);
    }
  };
  useEffect(() => {
    let active = true;
    fetchTotpStatus()
      .then((r) => {
        if (active) setTotpOn(r.enabled);
      })
      .catch(() => {
        if (active) setTotpOn(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const [downloading, setDownloading] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [exportError, setExportError] = useState("");

  // Deep links: /settings#plan (coach badge), #privacy, etc.
  useEffect(() => {
    if (SECTION_IDS.includes(hash as SectionId)) {
      setSection(hash as SectionId);
    }
  }, [hash]);

  // Keep the edit draft in sync with the loaded profile.
  useEffect(() => {
    if (profile) {
      setDraft(profile);
      setPrefs({
        reply: profile.notificationPrefs?.reply ?? true,
        reshare: profile.notificationPrefs?.reshare ?? true,
        follow: profile.notificationPrefs?.follow ?? true,
      });
    }
  }, [profile]);

  const applyServerSubscription = (json: any): boolean => {
    const srv = json?.data?.subscription;
    if (!srv?.tier || srv.tier === "free") return false;
    const now = new Date();
    saveSubscription({
      tier: srv.tier as PlanTier,
      startDate: now.toISOString(),
      expiryDate: srv.currentPeriodEnd || now.toISOString(),
      paymentMethod: "polar",
    });
    setSub(loadSubscription());
    return true;
  };

  useEffect(() => {
    setSub(loadSubscription());
    const handler = () => setSub(loadSubscription());
    window.addEventListener("fitmentor:subscription", handler);
    getSubServer()
      .then(applyServerSubscription)
      .catch(() => undefined);
    return () => window.removeEventListener("fitmentor:subscription", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Polar checkout returns to ?checkout=success — activate + poll here.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    window.history.replaceState(window.history.state, "", `${window.location.pathname}#plan`);
    setSection("plan");
    let attempts = 6;
    const poll = () => {
      getSubServer()
        .then((json: any) => {
          if (applyServerSubscription(json)) {
            toast.success(`${getPlanName(json.data.subscription.tier)} plan activated`);
          } else if (attempts > 0) {
            attempts -= 1;
            setTimeout(poll, 2000);
          } else {
            toast.message("Payment received — refresh in a moment if your plan hasn't updated.");
          }
        })
        .catch(() => {
          if (attempts > 0) {
            attempts -= 1;
            setTimeout(poll, 2000);
          }
        });
    };
    poll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pricing popup → sign-up resume: ?plan=<tier> opens the paywall here.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const plan = validPaidTier(params.get("plan"));
    if (!plan) return;
    clearPlanIntent();
    setPaywallTier(plan);
    setPaywallOpen(true);
    setSection("plan");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}#plan`);
  }, []);

  const loadBlocked = async () => {
    setBlockedLoading(true);
    try {
      const { community } = await import("@/utils/community");
      const data = await community.blockedUsers(50);
      setBlocked(data.blockedUsers);
    } catch {
      setBlocked([]);
    } finally {
      setBlockedLoading(false);
    }
  };

  useEffect(() => {
    if (section === "privacy") void loadBlocked();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const draftTargets = draft ? calcTargets(draft) : null;
  const activeSub =
    sub && sub.tier !== "free" && new Date(sub.expiryDate) > new Date() ? sub : null;
  const displayName = profile?.name || authUser?.email?.split("@")[0] || "User";

  const persistProfile = async (next: Profile): Promise<boolean> => {
    const res: any = await saveProfileServer({ data: next });
    if (res && res.ok === false) return false;
    saveProfile(next);
    return true;
  };

  const saveEdits = async () => {
    if (!draft || savingProfile) return;
    setSavingProfile(true);
    try {
      const ok = await persistProfile({
        ...draft,
        avatarKey: profile?.avatarKey ?? null,
        avatarUrl: profile?.avatarUrl ?? null,
      });
      if (ok) toast.success("Profile saved");
      else toast.error("Could not save your profile");
    } catch {
      toast.error("Could not save your profile");
    } finally {
      setSavingProfile(false);
    }
  };

  const togglePref = async (key: keyof NotifPrefs) => {
    if (!profile) return;
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    try {
      const ok = await persistProfile({ ...profile, notificationPrefs: next });
      if (!ok) throw new Error("save failed");
    } catch {
      setPrefs(prefs);
      toast.error("Could not save notification settings");
    }
  };

  const applySavedAvatar = (saved: Profile | null | undefined) => {
    if (!saved?.avatarUrl || !profile) return;
    const updated = { ...profile, avatarKey: saved.avatarKey ?? null, avatarUrl: saved.avatarUrl };
    saveProfile(updated);
    setDraft((prev) => (prev ? { ...prev, avatarKey: updated.avatarKey, avatarUrl: updated.avatarUrl } : prev));
    toast.success("Avatar updated");
  };

  const pickAvatar = async () => {
    if (avatarBusy) return;
    try {
      const { isNativePlatform, pickNativeMedia } = await import("@/utils/community");
      if (isNativePlatform()) {
        setAvatarBusy(true);
        const picked = await pickNativeMedia();
        const image = picked.find((p) => p.mimeType.startsWith("image/")) ?? picked[0];
        if (!image) return;
        applySavedAvatar(await uploadAvatarNative(image));
      } else {
        avatarInputRef.current?.click();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update your avatar");
    } finally {
      setAvatarBusy(false);
    }
  };

  const onAvatarFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setAvatarBusy(true);
    const preview = URL.createObjectURL(file);
    setAvatarPreview(preview);
    try {
      const { blob, contentType } = await prepareAvatarImage(file);
      // Route through the same server-fn pair uploadAvatarBlob uses, but with
      // this page's useServerFn wrappers for native compatibility.
      const presigned = await requestAvatarServer({ data: { contentType, size: blob.size } });
      const upload = (presigned as any)?.data;
      if (!upload) throw new Error("Avatar uploads are not available right now.");
      const response = await fetch(upload.uploadUrl, {
        method: "PUT",
        headers: upload.headers,
        body: blob,
      });
      if (!response.ok) throw new Error("Upload failed. Try again.");
      const saved = await saveAvatarServer({ data: { key: upload.key } });
      applySavedAvatar(saved?.data?.profile ?? null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update your avatar");
    } finally {
      setAvatarBusy(false);
      setTimeout(() => setAvatarPreview(null), 800);
    }
  };

  const removeAvatarFlow = async () => {
    if (avatarBusy || !profile) return;
    setAvatarBusy(true);
    try {
      const res: any = await removeAvatarServer();
      const updated = { ...profile, avatarKey: null, avatarUrl: null };
      saveProfile(updated);
      setDraft((prev) => (prev ? { ...prev, avatarKey: null, avatarUrl: null } : prev));
      void res;
      toast.success("Avatar removed");
    } catch {
      toast.error("Could not remove your avatar");
    } finally {
      setAvatarBusy(false);
    }
  };

  const openAvatarSheet = () => {
    setGenStyle(profile?.avatarStyle === "illustration" ? "illustration" : "initials");
    setGenColor(profile?.avatarColor ?? "orange");
    setGenSeed(profile?.avatarSeed ?? "aurora");
    setAvatarSheetOpen(true);
  };

  const saveInlineName = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed.length > 40) {
      toast.error("Name must be 1–40 characters");
      return;
    }
    const base = draft ?? profile;
    if (!base) return;
    const next = { ...base, name: trimmed };
    const ok = await persistProfile(next);
    if (ok) {
      saveProfile(next);
      setDraft(next);
      setEditingName(false);
      toast.success("Name updated");
    } else {
      toast.error("Could not save your name");
    }
  };

  const saveGeneratedAvatar = async () => {
    if (!profile || avatarBusy) return;
    setAvatarBusy(true);
    try {
      const base = draft ?? profile;
      if (profile.avatarKey) {
        await removeAvatarServer();
      }
      const next = {
        ...base,
        avatarKey: null,
        avatarUrl: null,
        avatarStyle: genStyle,
        avatarSeed: genSeed,
        avatarColor: genColor,
      };
      const ok = await persistProfile(next);
      if (ok) {
        saveProfile(next);
        setDraft(next);
        setAvatarSheetOpen(false);
        toast.success("Avatar updated");
      } else {
        toast.error("Could not save your avatar");
      }
    } catch {
      toast.error("Could not save your avatar");
    } finally {
      setAvatarBusy(false);
    }
  };

  const unblock = async (person: SuggestedUser) => {
    try {
      const { community } = await import("@/utils/community");
      await community.unblockUser(person.user_id);
      setBlocked((prev) => prev.filter((u) => u.user_id !== person.user_id));
      toast.success(`Unblocked ${person.name}`);
    } catch {
      toast.error("Could not unblock this account");
    }
  };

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

  const navValue = (id: SectionId): string | undefined => {
    switch (id) {
      case "plan":
        return getPlanName(activeSub?.tier ?? "free");
      case "notifications": {
        const on = Object.values(prefs).filter(Boolean).length;
        return `${on} of 3 on`;
      }
      case "privacy":
        return blocked.length > 0 ? `${blocked.length} blocked` : undefined;
      case "appearance":
        return themeMode === "system" ? "System" : themeMode === "dark" ? "Dark" : "Light";
      case "session":
        return authUser?.email ?? undefined;
      default:
        return undefined;
    }
  };

  const groupLabels = ["Account", "Preferences", "Privacy & data", "Security & session"];
  const searchResults = query.trim()
    ? SECTIONS.filter((s) =>
        `${s.label} ${s.group} ${s.keywords}`.toLowerCase().includes(query.trim().toLowerCase()),
      )
    : [];

  const goToSection = (id: SectionId) => {
    setSection(id);
    setQuery("");
  };

  const navRow = (item: (typeof SECTIONS)[number]) => {
    const Icon = item.icon;
    const value = navValue(item.id);
    const active = (section ?? "profile") === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => setSection(item.id)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition-colors",
          active
            ? "bg-secondary text-foreground"
            : "text-muted-foreground hover:bg-secondary hover:text-foreground",
        )}
      >
        <Icon className="h-4 w-4 shrink-0 text-orange" />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{item.label}</span>
          {value ? <span className="block truncate text-xs text-muted-foreground">{value}</span> : null}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground lg:hidden" />
      </button>
    );
  };

  const sectionShell = (id: SectionId, title: string, blurb: string, children: React.ReactNode) => (
    <section aria-label={title}>
      <button
        type="button"
        onClick={() => setSection(null)}
        className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground lg:hidden"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Settings
      </button>
      <h2 className="mt-4 text-xl font-semibold lg:mt-0">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{blurb}</p>
      <div className="mt-4 space-y-4">{children}</div>
      <span className="hidden">{id}</span>
    </section>
  );

  const setDraftField = <K extends keyof Profile>(field: K, value: Profile[K]) => {
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const profilePane = profile ? (
    sectionShell(
      "profile",
      "Personal details",
      "Your photo, basics and daily targets. Changes save to your coach everywhere.",
      <>
        <div className="rounded-[2rem] border border-border bg-card p-6">
          <div className="flex flex-wrap items-center gap-4">
            <div className="relative">
              <button
                type="button"
                onClick={openAvatarSheet}
                disabled={avatarBusy || profileLoading}
                aria-label="Change avatar"
                className="relative block rounded-[2rem] transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <Avatar
                  url={avatarPreview ?? draft?.avatarUrl ?? profile.avatarUrl}
                  name={draft?.name ?? profile.name}
                  style={draft?.avatarStyle ?? profile.avatarStyle}
                  seed={draft?.avatarSeed ?? profile.avatarSeed}
                  color={draft?.avatarColor ?? profile.avatarColor}
                  className="h-24 w-24 rounded-[2rem]"
                  textClassName="text-2xl"
                />
                <span className="absolute -bottom-1 -right-1 flex h-8 w-8 items-center justify-center rounded-full bg-ink text-cream shadow">
                  {avatarBusy ? (
                    <Loader className="h-4 w-4 animate-spin" />
                  ) : (
                    <Camera className="h-4 w-4" />
                  )}
                </span>
              </button>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={onAvatarFile}
              />
            </div>
            <div className="min-w-0">
              {editingName ? (
                <div className="flex items-center gap-2">
                  <input
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    maxLength={40}
                    autoFocus
                    aria-label="Your name"
                    className="h-10 w-44 rounded-xl border border-border bg-background px-3 text-sm font-medium outline-none focus:border-orange"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void saveInlineName();
                      if (e.key === "Escape") setEditingName(false);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void saveInlineName()}
                    aria-label="Save name"
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-ink"
                  >
                    <Check className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingName(false)}
                    aria-label="Cancel name edit"
                    className="flex h-9 w-9 items-center justify-center rounded-full border border-border text-muted-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <p className="flex items-center gap-2 text-lg font-semibold">
                  <span className="truncate">{draft?.name ?? profile.name}</span>
                  <button
                    type="button"
                    aria-label="Edit name"
                    onClick={() => {
                      setNameDraft(draft?.name ?? profile.name);
                      setEditingName(true);
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </p>
              )}
              <p className="truncate text-sm text-muted-foreground">
                {authUser?.email ?? "Community member"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {GOAL_LABEL[profile.goal]} · {profile.experience} · {profile.place}
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={openAvatarSheet}
                  disabled={avatarBusy}
                  className="rounded-full border border-border px-3 py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  {avatarBusy ? "Uploading…" : "Change avatar"}
                </button>
                {profile.avatarKey ? (
                  <button
                    type="button"
                    onClick={removeAvatarFlow}
                    disabled={avatarBusy}
                    className="rounded-full border border-border px-3 py-1 text-[11px] font-semibold text-destructive disabled:opacity-50"
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>

        {draft ? (
          <div className="rounded-[2rem] border border-border bg-card p-6">
            <p className="label-micro text-muted-foreground">The basics</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <input
                  className={inputClass}
                  value={draft.name}
                  onChange={(e) => setDraftField("name", e.target.value)}
                />
              </Field>
              <Field label="Age">
                <input
                  type="number"
                  min={10}
                  max={100}
                  className={inputClass}
                  value={draft.age}
                  onChange={(e) => setDraftField("age", Number(e.target.value))}
                />
              </Field>
              <Field label="Gender">
                <select
                  className={inputClass}
                  value={draft.gender}
                  onChange={(e) => setDraftField("gender", e.target.value as Profile["gender"])}
                >
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                  <option value="other">Other</option>
                </select>
              </Field>
              <Field label="Goal">
                <select
                  className={inputClass}
                  value={draft.goal}
                  onChange={(e) => setDraftField("goal", e.target.value as Profile["goal"])}
                >
                  {(Object.keys(GOAL_LABEL) as (keyof typeof GOAL_LABEL)[]).map((goal) => (
                    <option key={goal} value={goal}>
                      {GOAL_LABEL[goal]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Height (cm)">
                <input
                  type="number"
                  min={100}
                  max={250}
                  className={inputClass}
                  value={draft.heightCm}
                  onChange={(e) => setDraftField("heightCm", Number(e.target.value))}
                />
              </Field>
              <Field label="Weight (kg)">
                <input
                  type="number"
                  min={30}
                  max={300}
                  className={inputClass}
                  value={draft.weightKg}
                  onChange={(e) => setDraftField("weightKg", Number(e.target.value))}
                />
              </Field>
              <Field label="Experience">
                <select
                  className={inputClass}
                  value={draft.experience}
                  onChange={(e) =>
                    setDraftField("experience", e.target.value as Profile["experience"])
                  }
                >
                  <option value="beginner">Beginner</option>
                  <option value="intermediate">Intermediate</option>
                  <option value="advanced">Advanced</option>
                </select>
              </Field>
              <Field label="Diet">
                <select
                  className={inputClass}
                  value={draft.diet}
                  onChange={(e) => setDraftField("diet", e.target.value as Profile["diet"])}
                >
                  <option value="veg">Vegetarian</option>
                  <option value="egg">Egg</option>
                  <option value="nonveg">Non-veg</option>
                </select>
              </Field>
              <Field label="Training place">
                <select
                  className={inputClass}
                  value={draft.place}
                  onChange={(e) => setDraftField("place", e.target.value as Profile["place"])}
                >
                  <option value="gym">Gym</option>
                  <option value="home">Home</option>
                </select>
              </Field>
              <Field label="Workout days / week">
                <select
                  className={inputClass}
                  value={draft.daysPerWeek}
                  onChange={(e) => setDraftField("daysPerWeek", Number(e.target.value))}
                >
                  {[2, 3, 4, 5, 6].map((days) => (
                    <option key={days} value={days}>
                      {days} days
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Food budget (₹/day)">
                <input
                  type="number"
                  min={0}
                  step={10}
                  className={inputClass}
                  value={draft.budgetPerDay}
                  onChange={(e) => setDraftField("budgetPerDay", Number(e.target.value))}
                />
              </Field>
              <Field label="Health conditions">
                <input
                  className={inputClass}
                  value={draft.healthConditions.join(", ")}
                  placeholder="e.g. knee pain, asthma"
                  onChange={(e) =>
                    setDraftField(
                      "healthConditions",
                      e.target.value.split(",").map((v) => v.trim()).filter(Boolean),
                    )
                  }
                />
              </Field>
            </div>
            {draftTargets ? (
              <div className="mt-5 grid grid-cols-2 gap-4 border-t border-border pt-4 sm:grid-cols-4">
                {[
                  ["Calories", draftTargets.calories, "kcal"],
                  ["Protein", draftTargets.protein, "g"],
                  ["Carbs", draftTargets.carbs, "g"],
                  ["Fat", draftTargets.fat, "g"],
                ].map(([label, value, unit]) => (
                  <div key={label as string}>
                    <p className="label-micro text-muted-foreground">{label}</p>
                    <p className="mt-1 text-xl font-medium tabular-nums">{value}</p>
                    <p className="text-[10px] text-muted-foreground">{unit}</p>
                  </div>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              onClick={saveEdits}
              disabled={savingProfile}
              className="mt-5 inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-background disabled:opacity-50"
            >
              {savingProfile ? <Loader className="h-3.5 w-3.5 animate-spin" /> : null}
              Save changes
            </button>
          </div>
        ) : null}
      </>,
    )
  ) : (
    sectionShell(
      "profile",
      "Personal details",
      "Your photo, basics and daily targets.",
      <div className="rounded-[2rem] border border-border bg-card p-6">
        <p className="text-sm text-muted-foreground">
          Finish setup to see and edit your profile here.
        </p>
        <Link
          to="/onboarding"
          className="mt-3 inline-block rounded-full bg-foreground px-4 py-2 text-xs font-semibold text-background"
        >
          Set up profile
        </Link>
      </div>,
    )
  );

  const planPane = sectionShell(
    "plan",
    "Plan & billing",
    "Free is a real plan. Paid tiers unlock the full coach and deeper feedback.",
    <>
      {activeSub ? (
        <div className="rounded-[2rem] bg-ink p-6 text-cream lg:p-8">
          <p className="label-micro text-orange">Active plan</p>
          <h3 className="mt-3 text-2xl font-semibold">{getPlanName(activeSub.tier)}</h3>
          <p className="mt-1 text-sm text-cream/60">
            Renews {new Date(activeSub.expiryDate).toLocaleDateString("en-IN")}
          </p>
          <div className="mt-5 border-t border-white/10 pt-4">
            <p className="text-xs leading-relaxed text-cream/55">
              Billing is handled by Polar. To stop future charges, cancel from the link in your
              Polar receipt email. Removing below only signs this device out of the premium plan.
            </p>
            <button
              type="button"
              onClick={() => {
                clearSubscription();
                setSub(null);
                toast.success("Premium removed from this device");
              }}
              className="mt-3 rounded-full border border-white/20 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-cream/80 hover:text-cream"
            >
              Remove from this device
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-[2rem] border border-border bg-card p-6">
          <p className="text-sm font-semibold">You’re on Free</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {isPlayBuild
              ? "Paid plans arrive on Google Play soon. Training, logging and your daily coach stay free."
              : "Upgrade for higher AI coach limits. Cancel anytime via Polar."}
          </p>
          {!isPlayBuild ? (
            <button
              type="button"
              onClick={() => {
                setPaywallTier(null);
                setPaywallOpen(true);
              }}
              className="mt-5 inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-2.5 text-xs font-semibold text-background transition-transform hover:-translate-y-0.5"
            >
              View plans
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      )}
    </>,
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
              onClick={() => {
                const resolved = saveThemeMode(option.id);
                setThemeMode(option.id);
                setResolvedTheme(resolved);
              }}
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
          <Toggle
            label={label}
            checked={prefs[key]}
            onChange={() => void togglePref(key)}
          />
        </div>
      ))}
    </div>,
  );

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
                  onClick={() => void unblock(person)}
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

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPwError("");
    setPwDone(false);
    if (pwNew.length < 10) {
      setPwError("New password must be at least 10 characters.");
      return;
    }
    if (pwNew !== pwConfirm) {
      setPwError("New passwords do not match.");
      return;
    }
    setPwBusy(true);
    try {
      const result = await setUserPassword({
        data: {
          currentPassword: pwCurrent || undefined,
          newPassword: pwNew,
        },
      });
      setPwBusy(false);
      if (result.ok) {
        setPwDone(true);
        setPwCurrent("");
        setPwNew("");
        setPwConfirm("");
        toast.success("Password saved");
      } else {
        setPwError(result.error);
      }
    } catch {
      setPwBusy(false);
      setPwError("Could not save the password right now. Please try again.");
    }
  };

  const startTotpSetup = async () => {
    setTotpError("");
    setTotpBusy(true);
    try {
      const r = await setupTotp();
      if (r.ok) {
        setTotpSetup({ secret: r.secret, otpauthUrl: r.otpauthUrl });
      } else {
        setTotpError(r.error);
      }
    } catch {
      setTotpError("Could not start 2FA setup");
    } finally {
      setTotpBusy(false);
    }
  };

  const confirmTotpEnable = async () => {
    setTotpError("");
    setTotpBusy(true);
    try {
      const r = await enableTotp({ data: { code: totpCode.trim() } });
      if (r.ok) {
        setTotpOn(true);
        setTotpSetup(null);
        setTotpCode("");
        setRecoveryCodes(r.recoveryCodes);
      } else {
        setTotpError(r.error);
      }
    } catch {
      setTotpError("Could not enable 2FA");
    } finally {
      setTotpBusy(false);
    }
  };

  const confirmTotpDisable = async () => {
    setTotpError("");
    setTotpBusy(true);
    try {
      const r = await disableTotp({
        data: disableUseRecovery
          ? { recoveryCode: disableCode.trim() }
          : { code: disableCode.trim() },
      });
      if (r.ok) {
        setTotpOn(false);
        setDisableCode("");
      } else {
        setTotpError(r.error);
      }
    } catch {
      setTotpError("Could not disable 2FA");
    } finally {
      setTotpBusy(false);
    }
  };

  const sessionPane = sectionShell(
    "session",
    "Session & sign-in",
    "Your sign-in state, password, and this device.",
    <div className="divide-y divide-border rounded-[2rem] border border-border bg-card px-6">
      <form onSubmit={savePassword} className="py-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-muted-foreground" />
          <p className="text-sm font-medium">Password</p>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Set or change the password you use to sign in with email. Google sign-in keeps working
          either way. If you already have a password, your current one is required.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Current password (if any)">
            <input
              type={pwShow ? "text" : "password"}
              autoComplete="current-password"
              value={pwCurrent}
              onChange={(e) => setPwCurrent(e.target.value)}
              placeholder="Leave blank if you have none"
              className={inputClass}
            />
          </Field>
          <Field label="New password">
            <span className="relative block">
              <input
                type={pwShow ? "text" : "password"}
                autoComplete="new-password"
                value={pwNew}
                onChange={(e) => setPwNew(e.target.value)}
                placeholder="At least 10 characters"
                className={`${inputClass} pr-11`}
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label={pwShow ? "Hide password" : "Show password"}
                onClick={() => setPwShow((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {pwShow ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </span>
          </Field>
          <Field label="Confirm new password">
            <input
              type={pwShow ? "text" : "password"}
              autoComplete="new-password"
              value={pwConfirm}
              onChange={(e) => setPwConfirm(e.target.value)}
              placeholder="Same password again"
              className={inputClass}
            />
          </Field>
        </div>
        {pwError ? (
          <p role="alert" className="mt-2 text-sm text-red-500">
            {pwError}
          </p>
        ) : null}
        {pwDone ? (
          <p className="mt-2 text-sm text-muted-foreground">Password saved.</p>
        ) : null}
        <button
          type="submit"
          disabled={pwBusy}
          className="mt-3 rounded-full bg-foreground px-4 py-2 text-[11px] font-semibold text-background disabled:pointer-events-none disabled:opacity-60"
        >
          {pwBusy ? "Saving…" : "Save password"}
        </button>
      </form>
      <div className="py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-muted-foreground" />
            <p className="text-sm font-medium">Two-factor authentication</p>
          </div>
          <span
            className={cn(
              "rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide",
              totpOn ? "bg-orange text-ink" : "border border-border text-muted-foreground",
            )}
          >
            {totpOn === null ? "…" : totpOn ? "On" : "Off"}
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Extra code from your authenticator app after your password, on email sign-in. Google
          sign-in keeps Google’s own protection.
        </p>
        {totpError ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {totpError}
          </p>
        ) : null}
        {recoveryCodes ? (
          <div className="mt-3 rounded-2xl border border-orange/40 bg-orange/5 p-4">
            <p className="text-sm font-semibold">Save your recovery codes</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Shown once. Each code works one time if you lose your authenticator.
            </p>
            <ul className="mt-3 grid grid-cols-2 gap-1.5 font-mono text-sm">
              {recoveryCodes.map((code) => (
                <li key={code} className="rounded-lg bg-card px-2.5 py-1.5 text-center">
                  {code}
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => setRecoveryCodes(null)}
              className="mt-4 rounded-full bg-foreground px-4 py-1.5 text-[11px] font-semibold text-background"
            >
              I’ve saved them
            </button>
          </div>
        ) : totpSetup ? (
          <div className="mt-3">
            <p className="text-xs leading-relaxed text-muted-foreground">
              Scan this QR code with your authenticator app (or enter the key manually):
            </p>
            <div className="mt-3 flex justify-center">
              <span className="rounded-2xl bg-white p-3">
                <QRCode value={totpSetup.otpauthUrl} size={176} />
              </span>
            </div>
            <p className="mt-1.5 break-all rounded-xl border border-border bg-background px-3 py-2 font-mono text-xs">
              {totpSetup.secret}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <input
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                inputMode="numeric"
                maxLength={6}
                placeholder="123456"
                aria-label="Authenticator code"
                className="h-10 w-32 rounded-xl border border-border bg-background px-3 text-center text-sm tracking-[0.2em] outline-none focus:border-orange"
              />
              <button
                type="button"
                disabled={totpBusy || totpCode.trim().length < 6}
                onClick={() => void confirmTotpEnable()}
                className="rounded-full bg-foreground px-4 py-2 text-xs font-semibold text-background disabled:pointer-events-none disabled:opacity-50"
              >
                {totpBusy ? "Checking…" : "Confirm and enable"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTotpSetup(null);
                  setTotpCode("");
                  setTotpError("");
                }}
                className="text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : totpOn ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
              inputMode={disableUseRecovery ? "text" : "numeric"}
              maxLength={disableUseRecovery ? 20 : 6}
              placeholder={disableUseRecovery ? "Recovery code" : "Authenticator code"}
              aria-label={disableUseRecovery ? "Recovery code" : "Authenticator code to disable 2FA"}
              className="h-10 w-44 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-orange"
            />
            <button
              type="button"
              disabled={
                totpBusy || disableCode.trim().length < (disableUseRecovery ? 4 : 6)
              }
              onClick={() => void confirmTotpDisable()}
              className="rounded-full border border-destructive/60 px-4 py-2 text-xs font-semibold text-destructive disabled:pointer-events-none disabled:opacity-50"
            >
              {totpBusy ? "Checking…" : "Turn off 2FA"}
            </button>
            <button
              type="button"
              onClick={() => {
                setDisableUseRecovery((v) => !v);
                setDisableCode("");
              }}
              className="text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              {disableUseRecovery ? "Use authenticator code" : "Use recovery code"}
            </button>
          </div>
        ) : totpOn === false ? (
          <button
            type="button"
            disabled={totpBusy}
            onClick={() => void startTotpSetup()}
            className="mt-3 rounded-full bg-foreground px-4 py-2 text-xs font-semibold text-background disabled:pointer-events-none disabled:opacity-50"
          >
            {totpBusy ? "Starting…" : "Enable 2FA"}
          </button>
        ) : null}
      </div>
      <div className="py-4">
        <div className="flex items-center gap-2">
          <Fingerprint className="h-4 w-4 text-muted-foreground" />
          <p className="text-sm font-medium">Passkeys &amp; biometrics</p>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Sign in with Face ID, fingerprint or your device PIN instead of typing a password.
          Optional — password and authenticator codes always keep working.
        </p>
        {canPasskey ? (
          <div className="mt-3">
            {passkeys === null ? (
              <p className="text-xs text-muted-foreground">Loading passkeys…</p>
            ) : passkeys.length > 0 ? (
              <ul className="space-y-1.5">
                {passkeys.map((pk) => (
                  <li
                    key={pk.id}
                    className="flex items-center gap-3 rounded-2xl border border-border bg-background px-3.5 py-2.5"
                  >
                    <Fingerprint className="h-4 w-4 shrink-0 text-orange" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{pk.name}</span>
                      <span className="block text-[11px] text-muted-foreground">
                        Added {pk.created_at.slice(0, 10)}
                        {pk.last_used_at ? ` · last used ${pk.last_used_at.slice(0, 10)}` : ""}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={pkBusy}
                      onClick={() => void removePasskey(pk.id)}
                      className="shrink-0 rounded-full border border-border px-3 py-1 text-[11px] font-semibold text-destructive disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">No passkeys yet on this account.</p>
            )}
            <button
              type="button"
              disabled={pkBusy}
              onClick={() => void addPasskey()}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-foreground px-4 py-2 text-xs font-semibold text-background disabled:pointer-events-none disabled:opacity-50"
            >
              <Fingerprint className="h-4 w-4" />
              {pkBusy ? "Waiting for device prompt…" : "Add a passkey"}
            </button>
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">
            Passkeys aren’t supported in this browser/app yet — authenticator 2FA above works
            everywhere.
          </p>
        )}
        {isNative() ? (
          <div className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-4">
            <div>
              <p className="text-sm font-medium">Biometric unlock</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Face/fingerprint to open the app on this device.
              </p>
            </div>
            <button
              type="button"
              disabled={pkBusy}
              onClick={() => void toggleBiometric()}
              className={cn(
                "shrink-0 rounded-full px-4 py-2 text-xs font-semibold disabled:pointer-events-none disabled:opacity-50",
                bioOn ? "bg-orange text-ink" : "border border-border hover:border-foreground/40",
              )}
            >
              {bioOn ? "On — tap to turn off" : "Turn on"}
            </button>
          </div>
        ) : null}
      </div>
      <div className="py-4">
        {confirmForget ? (
          <div>
            <p className="text-sm font-medium text-destructive">Sign out of this device?</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              You’ll be signed out on this device. You’ll need to sign in again.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  void forgetDevice().then(() => {
                    window.location.href = "/";
                  });
                }}
                className="rounded-full bg-destructive px-4 py-1.5 text-[11px] font-semibold text-white"
              >
                Sign out
              </button>
              <button
                type="button"
                onClick={() => setConfirmForget(false)}
                className="rounded-full border border-border px-4 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Sign out</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                End your session on this device only.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setConfirmForget(true)}
              className="shrink-0 rounded-full border border-border px-3.5 py-1.5 text-[11px] font-semibold text-destructive"
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    </div>,
  );

  const panes: Record<SectionId, React.ReactNode> = {
    profile: profilePane,
    plan: planPane,
    appearance: appearancePane,
    notifications: notificationsPane,
    privacy: privacyPane,
    session: sessionPane,
  };
  const visibleSection: SectionId = section ?? "profile";

  if (profileLoading && !profile) {
    return (
      <MobileShell wide>
        <div className="mx-auto w-full max-w-6xl px-5 pb-10 pt-8 lg:px-8">
          <div className="h-8 w-40 animate-pulse rounded-full bg-secondary" />
          <div className="mt-6 grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
            <div className="h-64 animate-pulse rounded-[2rem] bg-secondary" />
            <div className="h-64 animate-pulse rounded-[2rem] bg-secondary" />
          </div>
        </div>
      </MobileShell>
    );
  }

  return (
    <MobileShell wide>
      <div className="mx-auto w-full max-w-6xl px-5 pb-10 pt-8 lg:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/home"
            aria-label="Back to home"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <div className="ml-auto flex min-w-56 flex-1 items-center gap-2 rounded-full border border-border bg-background px-4 sm:max-w-xs">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search settings"
              placeholder="Search settings…"
              className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>

        {query.trim() ? (
          <div className="mt-5 rounded-[2rem] border border-border bg-card p-3">
            {searchResults.length > 0 ? (
              <div className="space-y-1">
                {searchResults.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => goToSection(item.id)}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium hover:bg-secondary"
                    >
                      <Icon className="h-4 w-4 shrink-0 text-orange" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.label}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {item.group}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="px-3 py-4 text-sm text-muted-foreground">
                No settings match “{query.trim()}”.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-6 grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start">
            <aside className={section ? "hidden lg:block" : "block"} aria-label="Settings sections">
              <div className="space-y-4 lg:sticky lg:top-6">
                <div className="flex items-center gap-3 rounded-[2rem] border border-border bg-card p-4">
                  <Avatar
                    url={profile?.avatarUrl}
                    name={displayName}
                    className="h-11 w-11"
                    textClassName="text-sm"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{displayName}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {authUser?.email ?? "Community member"}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-orange px-2.5 py-0.5 text-[11px] font-semibold text-ink">
                    {getPlanName(activeSub?.tier ?? "free")}
                  </span>
                </div>
                {groupLabels.map((group) => (
                  <nav key={group} aria-label={group} className="space-y-1">
                    <p className="label-micro px-3 text-muted-foreground">{group}</p>
                    {SECTIONS.filter((item) => item.group === group).map(navRow)}
                  </nav>
                ))}
              </div>
            </aside>

            <section
              className={section ? "block" : "hidden lg:block"}
              aria-label={SECTIONS.find((s) => s.id === visibleSection)?.label}
            >
              {panes[visibleSection]}
            </section>
          </div>
        )}
      </div>

      <Dialog open={avatarSheetOpen} onOpenChange={setAvatarSheetOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md rounded-[2rem] p-0">
          <div className="p-6">
            <DialogTitle className="text-lg font-semibold">Create your avatar</DialogTitle>
            <DialogDescription className="mt-1 text-sm text-muted-foreground">
              Upload a photo, or generate one — it’s saved to your profile everywhere.
            </DialogDescription>

            <div className="mt-6 flex justify-center">
              <Avatar
                name={draft?.name ?? profile?.name ?? "You"}
                style={genStyle}
                seed={genSeed}
                color={genColor}
                className="h-24 w-24 rounded-[2rem]"
                textClassName="text-2xl"
              />
            </div>

            <button
              type="button"
              disabled={avatarBusy}
              onClick={() => {
                setAvatarSheetOpen(false);
                void pickAvatar();
              }}
              className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-foreground text-sm font-semibold text-background disabled:opacity-50"
            >
              <Camera className="h-4 w-4" /> Upload a photo
            </button>

            <div className="mt-6 flex gap-2" role="tablist" aria-label="Avatar style">
              {(
                [
                  ["initials", "Initials"],
                  ["illustration", "Illustrated"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={genStyle === value}
                  onClick={() => setGenStyle(value)}
                  className={cn(
                    "min-h-11 flex-1 rounded-full text-sm font-semibold transition-colors",
                    genStyle === value
                      ? "bg-orange text-ink"
                      : "border border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <p className="label-micro mt-6 text-muted-foreground">Colour</p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {AVATAR_COLORS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  aria-label={`${c.label} avatar colour`}
                  aria-pressed={genColor === c.key}
                  onClick={() => setGenColor(c.key)}
                  className={cn(
                    "h-9 w-9 rounded-full border-2 transition-transform hover:scale-110",
                    genColor === c.key ? "border-foreground" : "border-transparent",
                  )}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>

            {genStyle === "illustration" ? (
              <>
                <p className="label-micro mt-6 text-muted-foreground">Pattern</p>
                <div className="mt-2.5 grid grid-cols-3 gap-2">
                  {["aurora", "orbit", "bloom", "wave", "ring", "peak"].map((seed) => (
                    <button
                      key={seed}
                      type="button"
                      aria-label={`Illustrated avatar pattern ${seed}`}
                      aria-pressed={genSeed === seed}
                      onClick={() => setGenSeed(seed)}
                      className={cn(
                        "overflow-hidden rounded-2xl border-2 transition-all",
                        genSeed === seed
                          ? "border-orange"
                          : "border-transparent hover:border-foreground/30",
                      )}
                    >
                      <GeneratedAvatarSvg
                        seed={seed}
                        color={genColor}
                        name={draft?.name ?? profile?.name ?? "You"}
                        className="h-16 w-full"
                      />
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setGenSeed(
                      ["aurora", "orbit", "bloom", "wave", "ring", "peak"][
                        Math.floor(Math.random() * 6)
                      ],
                    )
                  }
                  className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
                >
                  <Shuffle className="h-3.5 w-3.5" /> Shuffle pattern
                </button>
              </>
            ) : null}

            <button
              type="button"
              disabled={avatarBusy}
              onClick={() => void saveGeneratedAvatar()}
              className="mt-7 flex min-h-12 w-full items-center justify-center rounded-full bg-orange text-sm font-semibold text-ink disabled:opacity-50"
            >
              {avatarBusy ? "Saving…" : "Use this avatar"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <PaywallDialog
        open={paywallOpen}
        preselected={paywallTier}
        onClose={() => {
          setPaywallOpen(false);
          setPaywallTier(null);
        }}
      />
    </MobileShell>
  );
}
