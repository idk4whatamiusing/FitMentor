import { useEffect, useState, type ReactNode } from "react";
import { Eye, EyeOff, Fingerprint, KeyRound, Shield } from "lucide-react";
import { QRCode } from "react-qr-code";
import { toast } from "sonner";
import {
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
  type PasskeyMeta,
} from "@/utils/oauth";
import { createPasskeyFromOptions, friendlyPasskeyError, passkeysSupported } from "@/utils/passkey";
import { isNative } from "@/utils/platform";
import { cn } from "@/utils/cn";
import { Field, inputClass, SettingsSection, type SectionId } from "./shared";

export function SessionPane({ onBack }: { onBack: () => void }) {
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

  const sectionShell = (_id: SectionId, title: string, blurb: string, children: ReactNode) => (
    <SettingsSection title={title} blurb={blurb} onBack={onBack}>
      {children}
    </SettingsSection>
  );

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
        {pwDone ? <p className="mt-2 text-sm text-muted-foreground">Password saved.</p> : null}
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
              totpOn ? "bg-orange text-white" : "border border-border text-muted-foreground",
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
              aria-label={
                disableUseRecovery ? "Recovery code" : "Authenticator code to disable 2FA"
              }
              className="h-10 w-44 rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-orange"
            />
            <button
              type="button"
              disabled={totpBusy || disableCode.trim().length < (disableUseRecovery ? 4 : 6)}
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
                bioOn ? "bg-orange text-white" : "border border-border hover:border-foreground/40",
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

  return sessionPane;
}
