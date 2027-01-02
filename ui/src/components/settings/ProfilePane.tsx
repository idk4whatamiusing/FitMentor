import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Camera, Check, Loader, Pencil, Shuffle, X } from "lucide-react";
import { toast } from "sonner";
import { AVATAR_COLORS, Avatar, GeneratedAvatarSvg } from "@/components/Avatar";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { calcTargets, saveProfile, GOAL_LABEL } from "@/utils/profile";
import type { Profile } from "@fitmentor/shared";
import { syncProfile, requestAvatarUpload, saveAvatar, removeAvatar } from "@/services/sync";
import { prepareAvatarImage, uploadAvatarNative } from "@/utils/avatar";
import { cn } from "@/utils/cn";
import { LEGAL_VERSION } from "@/utils/legal";
import { Field, inputClass, SettingsSection, type SectionId } from "./shared";

export function ProfilePane({
  profile,
  profileLoading,
  email,
  onBack,
}: {
  profile: Profile | null;
  profileLoading: boolean;
  email?: string;
  onBack: () => void;
}) {
  const saveProfileServer = useServerFn(syncProfile);
  const requestAvatarServer = useServerFn(requestAvatarUpload);
  const saveAvatarServer = useServerFn(saveAvatar);
  const removeAvatarServer = useServerFn(removeAvatar);
  const authUser = email ? { email } : null;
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
  const [healthConsentChecked, setHealthConsentChecked] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Keep the edit draft in sync with the loaded profile.
  useEffect(() => {
    if (profile) {
      setDraft(profile);
      setHealthConsentChecked(false);
    }
  }, [profile]);

  const draftTargets = draft ? calcTargets(draft) : null;

  const persistProfile = async (next: Profile): Promise<boolean> => {
    const res = await saveProfileServer({ data: next });
    if (res && typeof res === "object" && "ok" in res && res.ok === false) return false;
    saveProfile(next);
    return true;
  };

  const needsHealthConsent =
    (draft?.healthConditions.length ?? 0) > 0 && profile?.healthConsentVersion !== LEGAL_VERSION;

  const saveEdits = async () => {
    if (!draft || savingProfile) return;
    if (needsHealthConsent && !healthConsentChecked) {
      toast.error("Confirm consent before saving health information, or clear the field.");
      return;
    }
    setSavingProfile(true);
    try {
      const ok = await persistProfile({
        ...draft,
        healthConsentVersion: needsHealthConsent ? LEGAL_VERSION : draft.healthConsentVersion,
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

  const applySavedAvatar = (saved: Profile | null | undefined) => {
    if (!saved?.avatarUrl || !profile) return;
    const updated = { ...profile, avatarKey: saved.avatarKey ?? null, avatarUrl: saved.avatarUrl };
    saveProfile(updated);
    setDraft((prev) =>
      prev ? { ...prev, avatarKey: updated.avatarKey, avatarUrl: updated.avatarUrl } : prev,
    );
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
      const upload = (
        presigned as {
          data?: {
            uploadUrl: string;
            key: string;
            expiresIn: number;
            headers: Record<string, string>;
          };
        } | null
      )?.data;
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
      await removeAvatarServer();
      const updated = { ...profile, avatarKey: null, avatarUrl: null };
      saveProfile(updated);
      setDraft((prev) => (prev ? { ...prev, avatarKey: null, avatarUrl: null } : prev));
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

  const setDraftField = <K extends keyof Profile>(field: K, value: Profile[K]) => {
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const sectionShell = (_id: SectionId, title: string, blurb: string, children: ReactNode) => (
    <SettingsSection title={title} blurb={blurb} onBack={onBack}>
      {children}
    </SettingsSection>
  );

  const profilePane = profile
    ? sectionShell(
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
                      className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-white"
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
                    min={18}
                    max={120}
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
                    onChange={(e) => {
                      setHealthConsentChecked(false);
                      setDraftField(
                        "healthConditions",
                        e.target.value
                          .split(",")
                          .map((v) => v.trim())
                          .filter(Boolean),
                      );
                    }}
                  />
                </Field>
              </div>
              {needsHealthConsent ? (
                <label className="mt-4 flex items-start gap-2.5 rounded-2xl border border-border bg-card p-4 text-sm leading-relaxed text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={healthConsentChecked}
                    onChange={(event) => setHealthConsentChecked(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-orange"
                  />
                  <span>
                    I consent to FitMentor storing and using the health information above to
                    personalize my plans and safety-check workouts, meals, and coach guidance. I can
                    withdraw this consent by clearing this field or deleting my account.
                  </span>
                </label>
              ) : null}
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
    : sectionShell(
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
      );

  return (
    <>
      {profilePane}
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
                      ? "bg-orange text-white"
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
              className="mt-7 flex min-h-12 w-full items-center justify-center rounded-full bg-orange text-sm font-semibold text-white disabled:opacity-50"
            >
              {avatarBusy ? "Saving…" : "Use this avatar"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
