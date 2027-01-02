import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, ChevronRight, Search } from "lucide-react";
import { toast } from "sonner";
import { MobileShell } from "@/components/MobileShell";
import { Avatar } from "@/components/Avatar";
import { PaywallDialog, clearPlanIntent, validPaidTier } from "@/components/Paywall";
import { cn } from "@/utils/cn";
import { useAuth } from "@/utils/oauth";
import { useProfile, saveProfile } from "@/utils/profile";
import {
  loadSubscription,
  saveSubscription,
  clearSubscription,
  getPlanName,
  type PlanTier,
  type Subscription,
} from "@/utils/subscription";
import { syncProfile, fetchSubscription } from "@/services/sync";
import { proxySubscriptionPortal } from "@/services/api-proxy";
import type { SuggestedUser } from "@/utils/community";
import { loadThemeMode, resolveTheme, type Theme, type ThemeMode } from "@/utils/theme";
import { ProfilePane } from "@/components/settings/ProfilePane";
import { PlanPane } from "@/components/settings/PlanPane";
import { AppearancePane } from "@/components/settings/AppearancePane";
import { NotificationsPane } from "@/components/settings/NotificationsPane";
import { PrivacyPane } from "@/components/settings/PrivacyPane";
import { SessionPane } from "@/components/settings/SessionPane";
import {
  SECTIONS,
  SECTION_IDS,
  type NotifPrefs,
  type SectionId,
} from "@/components/settings/shared";

export const Route = createFileRoute("/settings")({
  head: () => ({ meta: [{ title: "Settings — FitMentor" }] }),
  component: SettingsPage,
});

function SettingsPage() {
  const authUser = useAuth();
  const hash = useLocation({ select: (location) => location.hash });
  const { profile, loading: profileLoading } = useProfile();
  const saveProfileServer = useServerFn(syncProfile);
  const portalServer = useServerFn(proxySubscriptionPortal);
  const getSubServer = useServerFn(fetchSubscription);

  const [section, setSection] = useState<SectionId | null>(null);
  const [query, setQuery] = useState("");
  const [sub, setSub] = useState<Subscription | null>(() => loadSubscription());
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [paywallTier, setPaywallTier] = useState<PlanTier | null>(null);
  const [prefs, setPrefs] = useState<NotifPrefs>({ reply: true, reshare: true, follow: true });
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [resolvedTheme, setResolvedTheme] = useState<Theme>("dark");
  const [blocked, setBlocked] = useState<SuggestedUser[]>([]);
  const [blockedLoading, setBlockedLoading] = useState(false);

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

  // Deep links: /settings#plan (coach badge), #privacy, etc.
  useEffect(() => {
    if (SECTION_IDS.includes(hash as SectionId)) {
      setSection(hash as SectionId);
    }
  }, [hash]);

  // Keep notification preferences in sync with the loaded profile.
  useEffect(() => {
    if (profile) {
      setPrefs({
        reply: profile.notificationPrefs?.reply ?? true,
        reshare: profile.notificationPrefs?.reshare ?? true,
        follow: profile.notificationPrefs?.follow ?? true,
      });
    }
  }, [profile]);

  const applyServerSubscription = (json: unknown): boolean => {
    const srv = (json as { data?: { subscription?: { tier?: string; currentPeriodEnd?: string } } })
      ?.data?.subscription;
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
        .then((json) => {
          if (applyServerSubscription(json)) {
            const tier = (json as { data?: { subscription?: { tier: PlanTier } } }).data
              ?.subscription?.tier;
            if (tier) toast.success(`${getPlanName(tier)} plan activated`);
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
  }, [section]);

  const activeSub =
    sub && sub.tier !== "free" && new Date(sub.expiryDate) > new Date() ? sub : null;
  const displayName = profile?.name || authUser?.email?.split("@")[0] || "User";

  const togglePref = async (key: keyof NotifPrefs) => {
    if (!profile) return;
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    try {
      const res = await saveProfileServer({ data: { ...profile, notificationPrefs: next } });
      if (res && typeof res === "object" && "ok" in res && res.ok === false)
        throw new Error("save failed");
      saveProfile({ ...profile, notificationPrefs: next });
    } catch {
      setPrefs(prefs);
      toast.error("Could not save notification settings");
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
          {value ? (
            <span className="block truncate text-xs text-muted-foreground">{value}</span>
          ) : null}
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground lg:hidden" />
      </button>
    );
  };

  const onBack = () => setSection(null);

  const panes: Record<SectionId, React.ReactNode> = {
    profile: (
      <ProfilePane
        profile={profile}
        profileLoading={profileLoading}
        email={authUser?.email}
        onBack={onBack}
      />
    ),
    plan: (
      <PlanPane
        activeSub={activeSub}
        onRemove={() => {
          clearSubscription();
          setSub(null);
          toast.success("Premium removed from this device");
        }}
        onOpenPaywall={() => {
          setPaywallTier(null);
          setPaywallOpen(true);
        }}
        onManageBilling={() => {
          void (async () => {
            try {
              const res = await portalServer();
              if ("portal_url" in res && res.portal_url.startsWith("https://")) {
                window.location.href = res.portal_url;
              } else {
                toast.error(
                  "error" in res ? res.error : "Billing portal is unavailable right now.",
                );
              }
            } catch {
              toast.error("Billing portal is unavailable right now.");
            }
          })();
        }}
        onBack={onBack}
      />
    ),
    appearance: (
      <AppearancePane
        themeMode={themeMode}
        resolvedTheme={resolvedTheme}
        onThemeChange={(mode, resolved) => {
          setThemeMode(mode);
          setResolvedTheme(resolved);
        }}
        onBack={onBack}
      />
    ),
    notifications: (
      <NotificationsPane prefs={prefs} onToggle={(key) => void togglePref(key)} onBack={onBack} />
    ),
    privacy: (
      <PrivacyPane
        blocked={blocked}
        blockedLoading={blockedLoading}
        onUnblock={unblock}
        onBack={onBack}
      />
    ),
    session: <SessionPane onBack={onBack} />,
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
                  <span className="shrink-0 rounded-full bg-orange px-2.5 py-0.5 text-[11px] font-semibold text-white">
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
