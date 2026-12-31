import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { MobileShell } from "@/components/MobileShell";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  ArrowUp,
  FileText,
  Flame,
  History,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Mic,
  Pause,
  Paperclip,
  Pencil,
  Play,
  Plus,
  Share2,
  Sparkles,
  Square,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import ReactMarkdown from "react-markdown";
import { SharePostDialog } from "@/components/SharePostDialog";
import { PaywallDialog } from "@/components/Paywall";
import type { ShareCard } from "@/utils/community";
import {
  proxyCoachSessions,
  proxyCoachSession,
  proxyCoachQuota,
  proxyCreateCoachSession,
  proxyDeleteCoachSession,
  proxyRenameCoachSession,
} from "@/services/api-proxy";
import { askCoach, generateChatTitle } from "@/services/coach-functions";
import { askCoachStream } from "@/services/coach-stream";
import { uploadAiBlob, type AiAttachment } from "@/services/ai-media";
import { useServerFn } from "@tanstack/react-start";
import { SectionLabel } from "@/components/editorial";
import { cn } from "@/utils/cn";
import {
  getPlanName,
  loadSubscription,
  saveSubscription,
  tierRank,
  type PlanTier,
} from "@/utils/subscription";
import { useProfile, calcTargets, GOAL_LABEL } from "@/utils/profile";
import { last7, computeStreak, loadLogs, mergeServerLogs, todayKey } from "@/utils/habits";
import { fetchLogRange, fetchSubscription } from "@/services/sync";

export const Route = createFileRoute("/coach")({
  head: () => ({ meta: [{ title: "Coach — FitMentor" }] }),
  component: Coach,
});

type LocalAttachment = AiAttachment & {
  label: string;
  previewUrl?: string;
  fileName?: string;
  fileSize?: number;
  durationSec?: number;
};

type Msg = {
  role: "user" | "assistant";
  content: string;
  attachments?: LocalAttachment[];
};

function attachmentKindLabel(kind: string): string {
  return kind === "audio" ? "Voice note" : kind === "image" ? "Photo" : kind === "pdf" ? "PDF" : "Attachment";
}

function summarizeAttachments(list: Array<{ kind: string }>): string {
  const labels = [...new Set(list.map((a) => attachmentKindLabel(a.kind)))];
  if (labels.length === 0) return "Attachment";
  if (labels.length <= 2) return labels.join(" + ");
  return `${list.length} attachments`;
}

function formatFileSize(bytes?: number): string | undefined {
  if (!bytes) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds?: number): string | undefined {
  if (!seconds || seconds <= 0) return undefined;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Minimal voice-note player that sits directly on the bubble background. */
function VoicePlayer({ src, label }: { src: string; label: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
    } else {
      void audio.play().catch(() => undefined);
    }
  };

  const seek = (event: React.ChangeEvent<HTMLInputElement>) => {
    const audio = audioRef.current;
    const next = Number(event.target.value);
    if (audio) audio.currentTime = next;
    setCurrent(next);
  };

  const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;

  return (
    <div className="flex items-center gap-2.5">
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? `Pause ${label}` : `Play ${label}`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange text-ink transition-transform hover:scale-105"
      >
        {playing ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
      </button>
      <input
        type="range"
        min={0}
        max={duration || 0}
        step={0.1}
        value={current}
        onChange={seek}
        aria-label="Seek voice note"
        className="h-1 w-36 cursor-pointer appearance-none rounded-full sm:w-44 [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-orange [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-orange"
        style={{
          background: `linear-gradient(to right, #f97316 ${pct}%, rgba(127,127,127,0.35) ${pct}%)`,
        }}
      />
      <span className="text-[11px] tabular-nums opacity-80">
        {formatClock(current)} / {formatClock(duration)}
      </span>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
    </div>
  );
}

type QuotaWindow = { window: string; used: number; limit: number; reset_at: number };

type QuotaInfo = {
  used: number;
  limit: number;
  tier?: string;
  windows?: QuotaWindow[];
  resetAt?: number | null;
};

const WINDOW_LABELS: Record<string, string> = {
  "5h": "5 hours",
  week: "This week",
  month: "This month",
};

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function windowResetLabel(w: QuotaWindow): string {
  const d = new Date(w.reset_at * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  if (w.window === "5h") return `resets ${hh}:${mm} UTC`;
  if (w.window === "week") return `resets ${WEEKDAY_SHORT[d.getUTCDay()]} ${hh}:${mm} UTC`;
  return `resets ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}`;
}

type SessionListItem = {
  id: string;
  title: string;
  messageCount: number;
};

const FALLBACK_STARTERS = [
  "Plan a full day of meals around my protein target",
  "Review my workout plan and fix what's missing",
  "My weight isn't changing — what should I check first?",
  "Give me a short workout for a busy day",
  "High-protein meals on my budget — what can I eat today?",
];

const COACH_TIPS = [
  "Sleep is a training day too: 7–9 hours protects tomorrow's workout quality.",
  "Anchor protein at every meal — dal, eggs, paneer, soya or chicken — instead of one big serving.",
  "Leave 1–2 reps in reserve on most sets; progress when form stays clean.",
  "A 10-minute walk after meals blunts glucose spikes and adds up fast.",
  "Keep lights low and screens away for the last 30 minutes before bed.",
];

function Coach() {
  const ask = useServerFn(askCoach);
  const genTitle = useServerFn(generateChatTitle);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [paywallTier, setPaywallTier] = useState<PlanTier | null>(null);
  const [pillSub, setPillSub] = useState(() => loadSubscription());
  const attachLocked = tierRank(pillSub?.tier) < 2;
  const openPaywallPro = () => {
    setPaywallTier("premium");
    setPaywallOpen(true);
  };
  useEffect(() => {
    const onSub = () => setPillSub(loadSubscription());
    onSub();
    window.addEventListener("fitmentor:subscription", onSub);
    return () => window.removeEventListener("fitmentor:subscription", onSub);
  }, []);
  const { profile } = useProfile();
  const [logsVersion, setLogsVersion] = useState(0);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const to = new Date();
        const from = new Date(to);
        from.setDate(to.getDate() - 6);
        const fmt = (d: Date) => d.toISOString().slice(0, 10);
        const remote = await fetchLogRange({ data: { from: fmt(from), to: fmt(to) } });
        if (remote.length) mergeServerLogs(remote);
      } catch {
        // fall back to locally cached logs below
      }
      if (active) setLogsVersion((v) => v + 1);
    })();
    const onLogs = () => setLogsVersion((v) => v + 1);
    window.addEventListener("fitmentor:logs", onLogs);
    return () => {
      active = false;
      window.removeEventListener("fitmentor:logs", onLogs);
    };
  }, []);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [todayOpen, setTodayOpen] = useState(false);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [share, setShare] = useState<{ card: ShareCard; caption: string } | null>(null);
  const [attachments, setAttachments] = useState<LocalAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadKind, setUploadKind] = useState<string | null>(null);
  const [slowHint, setSlowHint] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingStartedAt = useRef(0);
  const chunksRef = useRef<Blob[]>([]);
  const endRef = useRef<HTMLDivElement>(null);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const rows = (await proxyCoachSessions()) as Array<{
        id: string;
        title: string;
        message_count: number;
      }>;
      setSessions(rows.map((r) => ({ id: r.id, title: r.title, messageCount: r.message_count })));
    } catch {
      /* ignore */
    }
    setSessionsLoading(false);
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    let active = true;
    proxyCoachQuota()
      .then((data) => {
        if (active && data && typeof data.used === "number" && typeof data.limit === "number") {
          setQuota(data);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // Polar returns here after payment (?checkout=success) — poll until the
  // webhook lands, toast, and refresh quota so the new tier shows at once.
  const getSub = useServerFn(fetchSubscription);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    let attempts = 6;
    const poll = () => {
      getSub()
        .then((json: any) => {
          const srv = json?.data?.subscription;
          if (srv?.tier && srv.tier !== "free") {
            const now = new Date();
            saveSubscription({
              tier: srv.tier as PlanTier,
              startDate: now.toISOString(),
              expiryDate: srv.currentPeriodEnd || now.toISOString(),
              paymentMethod: "polar",
            });
            toast.success(`${getPlanName(srv.tier as PlanTier)} plan activated`);
            proxyCoachQuota()
              .then((data) => {
                if (data && typeof data.used === "number") setQuota(data);
              })
              .catch(() => undefined);
          } else if (attempts > 0) {
            attempts -= 1;
            setTimeout(poll, 2000);
          } else {
            toast.message(
              "Payment received — refresh in a moment if your plan hasn't updated.",
            );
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

  useEffect(() => {
    if (!loading) {
      setSlowHint(false);
      return;
    }
    const timer = setTimeout(() => setSlowHint(true), 20_000);
    return () => clearTimeout(timer);
  }, [loading]);

  useEffect(() => {
    if (!activeId && sessions.length > 0) {
      switchSession(sessions[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, loading]);

  async function switchSession(id: string) {
    try {
      const full = (await proxyCoachSession({ data: { id } })) as {
        messages: Array<{ role: string; content: string }>;
      } | null;
      if (!full) {
        toast.error("Could not load session");
        return;
      }
      const msgs: Msg[] = (full.messages || []).map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));
      setMessages(msgs);
      setActiveId(id);
      setSheetOpen(false);
    } catch {
      toast.error("Could not load session");
    }
  }

  async function newSession() {
    attachments.forEach((a) => {
      if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    });
    setAttachments([]);
    setMessages([]);
    setActiveId(null);
    setSheetOpen(false);
  }

  async function removeSession(e: React.MouseEvent, id: string) {
    e.stopPropagation();
    try {
      await proxyDeleteCoachSession({ data: { id } });
      if (activeId === id) {
        setMessages([]);
        setActiveId(null);
      }
      setSessions((prev) => prev.filter((s) => s.id !== id));
    } catch {
      toast.error("Could not delete session");
    }
  }

  function shareMessage(content: string) {
    setShare({
      card: {
        kind: "coach",
        title: "A note from my coach",
        body: content.slice(0, 800),
        date: new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
        footnote: "Shared with permission",
      },
      caption: "A note from my coach.",
    });
  }

  const isFirstMessage = messages.length === 0;

  async function maybeGenerateTitle(
    sid: string,
    userText: string,
    currentTitle: string | undefined,
  ) {
    if (currentTitle && currentTitle !== "New Chat") return;
    try {
      const { title } = await genTitle({ data: { userMessage: userText.slice(0, 500) } });
      await proxyRenameCoachSession({ data: { id: sid, title } });
      loadSessions();
    } catch {
      // non-critical
    }
  }

  async function attachBlob(blob: Blob, fileName?: string, durationSec?: number) {
    setUploading(true);
    setUploadKind(
      blob.type.startsWith("audio/")
        ? "voice note"
        : blob.type === "application/pdf"
          ? "PDF"
          : blob.type.startsWith("image/")
            ? "photo"
            : "file",
    );
    try {
      const attachment = await uploadAiBlob(blob);
      const label = attachmentKindLabel(attachment.kind);
      const ext = blob.type.includes("mp4")
        ? "m4a"
        : blob.type.includes("ogg")
          ? "ogg"
          : "webm";
      const name =
        fileName ?? (attachment.kind === "audio" ? `voice-note.${ext}` : label);
      const previewUrl =
        attachment.kind === "image" || attachment.kind === "audio"
          ? URL.createObjectURL(blob)
          : undefined;
      setAttachments((prev) =>
        [
          ...prev,
          { ...attachment, label, previewUrl, fileName: name, fileSize: blob.size, durationSec },
        ].slice(0, 4),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed. Please try again.");
    } finally {
      setUploading(false);
      setUploadKind(null);
    }
  }

  async function toggleRecording() {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setRecording(false);
        const mime = recorder.mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: mime });
        chunksRef.current = [];
        const secs = recordingStartedAt.current
          ? Math.round((Date.now() - recordingStartedAt.current) / 1000)
          : undefined;
        if (blob.size > 0) {
          const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
          void attachBlob(blob, `voice-note.${ext}`, secs && secs > 0 ? secs : undefined);
        }
      };
      recorderRef.current = recorder;
      recordingStartedAt.current = Date.now();
      recorder.start();
      setRecording(true);
    } catch {
      toast.error("Microphone is unavailable on this device.");
    }
  }

  async function send(text: string) {
    const q = text.trim();
    if ((!q && attachments.length === 0) || loading || uploading) return;

    let sid = activeId;
    let createdNow = false;
    if (!sid) {
      try {
        const created = (await proxyCreateCoachSession({ data: {} })) as { id: string } | null;
        if (!created) throw new Error("create failed");
        sid = created.id;
        setActiveId(sid);
        createdNow = true;
      } catch {
        toast.error("Could not create session");
        return;
      }
    }

    const curTitle = sessions.find((s) => s.id === sid)?.title;
    const shouldTitle = createdNow || isFirstMessage || curTitle === "New Chat" || !curTitle;

    const sentAttachments = attachments;
    const wireAttachments = sentAttachments.map(({ kind, key }) => ({ kind, key }));
    const newMsgs: Msg[] = [
      ...messages,
      {
        role: "user",
        content: q || summarizeAttachments(sentAttachments),
        attachments: sentAttachments.length ? sentAttachments : undefined,
      },
    ];
    setMessages([...newMsgs, { role: "assistant", content: "" }]);
    setInput("");
    setLoading(true);

    const finishReply = (
      replyText: string,
      meta?: { used?: number; limit?: number; windows?: QuotaWindow[]; resetAt?: number | null },
    ) => {
      if (typeof meta?.used === "number" && typeof meta?.limit === "number") {
        setQuota((prev) => ({
          used: meta.used as number,
          limit: meta.limit as number,
          tier: prev?.tier,
          windows: meta.windows ?? prev?.windows,
          resetAt: meta.resetAt ?? prev?.resetAt,
        }));
      }
      setAttachments([]);
      setMessages((prev) => {
        const copy = [...prev];
        if (copy[copy.length - 1]?.role === "assistant") {
          copy[copy.length - 1] = { role: "assistant", content: replyText };
        } else {
          copy.push({ role: "assistant", content: replyText });
        }
        return copy;
      });
      loadSessions();
      if (shouldTitle && q) maybeGenerateTitle(sid as string, q, curTitle);
    };

    let streamedText = "";
    try {
      const res = await askCoachStream(
        { session_id: sid as string, message: q, attachments: wireAttachments },
        (delta) => {
          streamedText += delta;
          setMessages((prev) => {
            const copy = [...prev];
            if (copy[copy.length - 1]?.role === "assistant") {
              copy[copy.length - 1] = { role: "assistant", content: streamedText };
            }
            return copy;
          });
        },
      );
      finishReply(res.reply, {
        used: res.used,
        limit: res.limit,
        windows: res.windows,
        resetAt: res.resetAt,
      });
    } catch (e) {
      if (streamedText) {
        toast.error("Reply stream interrupted — showing the partial answer.");
      } else if (typeof (e as { code?: unknown })?.code === "number") {
        // Streaming failed before any token (HTTP error): the server has not
        // persisted this turn yet, so the buffered call is safe to retry.
        try {
          const res = await ask({
            data: {
              session_id: sid,
              messages: [{ role: "user", content: q }],
              attachments: wireAttachments,
            },
          });
          finishReply(res.reply, {
        used: res.used,
        limit: res.limit,
        windows: res.windows,
        resetAt: res.resetAt,
      });
        } catch (fallbackError) {
          setMessages(newMsgs);
          const msg =
            fallbackError instanceof Error
              ? fallbackError.message
              : e instanceof Error
                ? e.message
                : "Coach is unavailable right now.";
          toast.error(msg);
        }
      } else {
        // Mid-stream failure with no text yet: the server already persisted
        // the user turn, so do not retry (would duplicate it).
        setMessages(newMsgs);
        toast.error(e instanceof Error ? e.message : "Coach is unavailable right now.");
      }
    } finally {
      setLoading(false);
    }
  }

  async function renameSession(id: string) {
    const cur = sessions.find((s) => s.id === id)?.title ?? "";
    const next = window.prompt("Rename chat", cur);
    if (next === null) return;
    const clean = next.trim().slice(0, 40);
    if (!clean || clean === cur) return;
    try {
      await proxyRenameCoachSession({ data: { id, title: clean } });
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, title: clean } : s)));
    } catch {
      toast.error("Could not rename");
    }
  }

  const quotaPctRaw = quota && quota.limit > 0 ? (quota.used / quota.limit) * 100 : 0;
  const quotaPct = Math.min(100, Math.round(quotaPctRaw));
  const formatPct = (value: number) =>
    String(parseFloat(Math.max(0, Math.min(100, value)).toFixed(2)));
  const tightestWindow = quota?.windows?.length
    ? quota.windows.reduce((a, b) =>
        b.used / Math.max(1, b.limit) > a.used / Math.max(1, a.limit) ? b : a,
      )
    : null;
  const totalMessages = sessions.reduce((n, s) => n + s.messageCount, 0);
  const tipOfDay = COACH_TIPS[Math.floor(Date.now() / 86_400_000) % COACH_TIPS.length];
  const pendingStatus = uploading
    ? `Uploading your ${uploadKind ?? "file"}…`
    : attachments.some((a) => a.kind === "audio")
      ? "Listening to your voice note…"
      : attachments.some((a) => a.kind === "pdf")
        ? "Reading your PDF…"
        : attachments.some((a) => a.kind === "image")
          ? "Looking at your photo…"
          : "Thinking…";

  const starters = (() => {
    if (!profile) return FALLBACK_STARTERS;
    const targets = calcTargets(profile);
    const week = last7();
    const workoutsThisWeek = week.filter((log) => log.workoutDone).length;
    const loggedDays = week.filter(
      (log) => log.workoutDone || log.water >= 6 || log.proteinG > 0,
    ).length;
    const streak = computeStreak();
    const dietLabel =
      profile.diet === "veg" ? "vegetarian" : profile.diet === "egg" ? "egg-based" : "non-veg";
    const placeLabel = profile.place === "home" ? "at home" : "at the gym";
    const weekPrompt =
      workoutsThisWeek === 0
        ? `I haven't trained this week — give me a simple plan ${placeLabel} to restart`
        : streak >= 3
          ? `I'm on a ${streak}-day streak — how do I keep progressing without burning out?`
          : `Review my last 7 days (${workoutsThisWeek} workouts, ${loggedDays} days logged) and fix what's missing`;
    const plateauPrompt =
      profile.goal === "muscle_gain"
        ? "My weight isn't moving — check my calories and protein and adjust"
        : profile.goal === "fat_loss"
          ? "I'm not losing fat — check my calories and tell me what to cut"
          : "Check my sleep, recovery and plan — what should I improve first?";
    return [
      `Plan today around ${targets.protein}g protein and ~${targets.calories} kcal for my ${GOAL_LABEL[profile.goal].toLowerCase()} goal`,
      weekPrompt,
      profile.place === "home"
        ? "Give me today's home workout with the equipment I have"
        : "Review my workout plan this week and fix the weak points",
      profile.budgetPerDay > 0
        ? `High-protein ${dietLabel} meals within ₹${profile.budgetPerDay}/day — what today?`
        : `High-protein ${dietLabel} meals on my budget — what today?`,
      plateauPrompt,
    ];
  })();

  void logsVersion;
  const todayTargets = profile ? calcTargets(profile) : null;
  const todayLog = loadLogs()[todayKey()] ?? {
    date: todayKey(),
    water: 0,
    sleep: 0,
    steps: 0,
    proteinG: 0,
    workoutDone: false,
  };
  const weekLogs = last7();
  const weekWorkouts = weekLogs.filter((log) => log.workoutDone).length;
  const proteinPct = todayTargets
    ? Math.min(100, Math.round((todayLog.proteinG / Math.max(1, todayTargets.protein)) * 100))
    : 0;

  const sidebarInfo = (
    <div className="space-y-4">
      <section aria-label="AI usage today" className="rounded-2xl border border-border bg-background p-4">
        <div className="flex items-center justify-between">
          <p className="label-micro text-muted-foreground">AI usage today</p>
          {quota?.tier ? (
            <button
              type="button"
              onClick={() => {
                setPaywallTier(null);
                setPaywallOpen(true);
              }}
              title="View plans"
              aria-label="View plans"
              className="rounded-full bg-orange px-2.5 py-0.5 text-[11px] font-semibold text-ink transition-opacity hover:opacity-85"
            >
              {getPlanName(quota.tier as PlanTier)}
            </button>
          ) : null}
        </div>
        {quota ? (
          <>
            <p className="mt-2 text-2xl font-semibold" title={`${quota.used} / ${quota.limit}`}>
              {formatPct(quotaPctRaw)}%
              <span className="text-sm font-normal text-muted-foreground"> used</span>
            </p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-secondary">
              <div
                className={`h-full rounded-full transition-all ${quotaPct >= 90 ? "bg-red-500" : "bg-orange"}`}
                style={{ width: `${quotaPct}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {quotaPctRaw >= 100
                ? `Limit reached — ${tightestWindow ? windowResetLabel(tightestWindow) : "resets soon"}`
                : tightestWindow
                  ? `${formatPct(100 - (tightestWindow.used / Math.max(1, tightestWindow.limit)) * 100)}% left · ${windowResetLabel(tightestWindow)}`
                  : `${formatPct(100 - quotaPctRaw)}% left · resets midnight UTC`}
            </p>
            {quotaPctRaw >= 90 && quota?.tier !== "unlimited" ? (
              <button
                type="button"
                onClick={() => setPaywallOpen(true)}
                className="mt-3 inline-flex items-center rounded-full bg-orange px-4 py-1.5 text-[11px] font-semibold text-ink transition-transform hover:-translate-y-0.5"
              >
                {quotaPctRaw >= 100 ? "Limit reached — view plans" : "Running low — view plans"}
              </button>
            ) : null}
            {(() => {
              if (!pillSub || pillSub.tier === "free" || pillSub.tier !== quota?.tier) return null;
              const ms = new Date(pillSub.expiryDate).getTime() - Date.now();
              if (ms <= 0 || ms > 3 * 86_400_000) return null;
              const days = Math.ceil(ms / 86_400_000);
              return (
                <p className="mt-2 text-[11px] font-medium text-orange">
                  {getPlanName(pillSub.tier)} ends in {days} day{days > 1 ? "s" : ""} — renew
                  anytime via your Polar receipt link
                </p>
              );
            })()}
            {quota.windows?.length ? (
              <div className="mt-3 space-y-2 border-t border-border pt-3">
                {quota.windows.map((w) => {
                  const pct = w.limit > 0 ? (w.used / w.limit) * 100 : 0;
                  return (
                    <div key={w.window}>
                      <div className="flex items-baseline justify-between text-[11px]">
                        <span className="font-medium">{WINDOW_LABELS[w.window] ?? w.window}</span>
                        <span className="text-muted-foreground">
                          {formatPct(pct)}% · {windowResetLabel(w)}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                        <div
                          className={`h-full rounded-full transition-all ${pct >= 90 ? "bg-red-500" : "bg-orange"}`}
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Usage unavailable right now.</p>
        )}
        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3 text-center">
          <div>
            <p className="text-base font-semibold">{sessions.length}</p>
            <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Chats</p>
          </div>
          <div>
            <p className="text-base font-semibold">{totalMessages}</p>
            <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Messages</p>
          </div>
        </div>
      </section>

      <section aria-label="What your coach knows" className="rounded-2xl border border-border bg-background p-4">
        <p className="text-sm font-semibold">Your coach knows</p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
          <li>Your goal, diet, budget and training place</li>
          <li>Your recent workouts and meal logs</li>
          <li>Facts you mention — injuries, equipment, schedule</li>
        </ul>
      </section>

      <section aria-label="Today so far" className="rounded-2xl border border-border bg-background p-4">
        <p className="text-sm font-semibold">Today so far</p>
        {profile && todayTargets ? (
          <>
            <div className="mt-3 flex items-baseline justify-between text-xs">
              <span className="text-muted-foreground">Protein</span>
              <span className="font-semibold">
                {todayLog.proteinG}g{" "}
                <span className="font-normal text-muted-foreground">/ {todayTargets.protein}g</span>
              </span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full bg-orange transition-all"
                style={{ width: `${proteinPct}%` }}
              />
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div>
                <p className="text-sm font-semibold">{todayLog.workoutDone ? "Done" : "Pending"}</p>
                <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Workout</p>
              </div>
              <div>
                <p className="text-sm font-semibold">{todayLog.water}</p>
                <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Water</p>
              </div>
              <div>
                <p className="text-sm font-semibold">{todayLog.steps.toLocaleString("en-IN")}</p>
                <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Steps</p>
              </div>
            </div>
            <div className="mt-3 flex gap-2 border-t border-border pt-3">
              <Link
                to="/food"
                className="flex-1 rounded-full border border-border py-1.5 text-center text-xs font-semibold transition-colors hover:border-foreground/30"
              >
                Log food
              </Link>
              <Link
                to="/train"
                className="flex-1 rounded-full bg-foreground py-1.5 text-center text-xs font-semibold text-background transition-opacity hover:opacity-85"
              >
                Today’s workout
              </Link>
            </div>
          </>
        ) : (
          <div className="mt-2">
            <p className="text-sm text-muted-foreground">Finish setup to see today’s targets.</p>
            <Link
              to="/onboarding"
              className="mt-2 inline-block text-xs font-semibold text-orange hover:underline"
            >
              Set up profile
            </Link>
          </div>
        )}
      </section>

      <section aria-label="Your week" className="rounded-2xl border border-border bg-background p-4">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">Your week</p>
          <span className="flex items-center gap-1 text-xs font-semibold text-orange">
            <Flame className="h-3.5 w-3.5" /> {computeStreak()} day streak
          </span>
        </div>
        <div className="mt-3 flex items-center justify-between">
          {weekLogs.map((log) => {
            const dayLetter = "SMTWTFS"[new Date(`${log.date}T00:00:00`).getDay()];
            const isToday = log.date === todayKey();
            return (
              <span
                key={log.date}
                title={log.date}
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-bold",
                  log.workoutDone
                    ? "bg-orange text-ink"
                    : log.water >= 6 || log.proteinG > 0
                      ? "bg-secondary text-foreground"
                      : "border border-border text-muted-foreground",
                  isToday && "ring-2 ring-orange ring-offset-2 ring-offset-background",
                )}
              >
                {dayLetter}
              </span>
            );
          })}
        </div>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {profile
            ? weekWorkouts >= profile.daysPerWeek
              ? `Plan complete: ${weekWorkouts} of ${profile.daysPerWeek} workouts done this week.`
              : todayLog.workoutDone
                ? `Today’s workout is done — ${weekWorkouts} of ${profile.daysPerWeek} this week.`
                : `${weekWorkouts} of ${profile.daysPerWeek} workouts this week. Today still counts.`
            : `${weekWorkouts} workout${weekWorkouts === 1 ? "" : "s"} in the last 7 days.`}
        </p>
      </section>

      <section aria-label="Coach tools" className="rounded-2xl border border-border bg-background p-4">
        <p className="text-sm font-semibold">Coach tools</p>
        <div className="mt-2 grid gap-2">
          <button
            type="button"
            disabled={loading || uploading}
            onClick={() => document.getElementById("coach-attach-input")?.click()}
            className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5 disabled:opacity-50"
          >
            <ImageIcon className="h-4 w-4 shrink-0 text-orange" />
            Check a meal photo
          </button>
          <Link
            to="/train"
            className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5"
          >
            <Video className="h-4 w-4 shrink-0 text-orange" />
            Check exercise form
          </Link>
          <button
            type="button"
            disabled={loading}
            onClick={() => void toggleRecording()}
            className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5 disabled:opacity-50"
          >
            {recording ? (
              <Square className="h-4 w-4 shrink-0 text-orange" />
            ) : (
              <Mic className="h-4 w-4 shrink-0 text-orange" />
            )}
            {recording ? "Stop recording" : "Ask by voice note"}
          </button>
        </div>
      </section>

      <section aria-label="Tip of the day" className="rounded-2xl border border-border bg-background p-4">
        <p className="label-micro text-muted-foreground">Tip of the day</p>
        <p className="mt-2 text-sm leading-relaxed">{tipOfDay}</p>
      </section>
    </div>
  );

  const sessionList = (
    <div className="space-y-1">
      <button
        onClick={newSession}
        className="mb-3 flex w-full items-center gap-2 rounded-full border border-border px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.1em] transition-colors hover:border-foreground/30"
      >
        <Plus className="h-3.5 w-3.5 text-orange" /> New chat
      </button>
      {sessionsLoading && sessions.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">Loading…</p>
      ) : null}
      {!sessionsLoading && sessions.length === 0 ? (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">No conversations yet.</p>
      ) : null}
      {sessions.map((s) => (
        <div
          key={s.id}
          className={cn(
            "group flex items-center gap-2 rounded-2xl px-3 py-2.5 transition-colors",
            activeId === s.id ? "bg-secondary" : "hover:bg-secondary/60",
          )}
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <button onClick={() => switchSession(s.id)} className="min-w-0 flex-1 text-left">
            <p className="truncate text-sm font-medium">{s.title}</p>
            <p className="text-[10px] text-muted-foreground">{s.messageCount} messages</p>
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              renameSession(s.id);
            }}
            className="shrink-0 rounded p-1 text-muted-foreground transition hover:text-foreground lg:opacity-0 lg:group-hover:opacity-100"
            title="Rename"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={(e) => removeSession(e, s.id)}
            className="shrink-0 rounded p-1 text-muted-foreground transition hover:text-destructive lg:opacity-0 lg:group-hover:opacity-100"
            title="Delete"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );

  return (
    <MobileShell wide>
      <div className="px-5 pt-8 lg:px-8 lg:pt-12">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <SectionLabel index="03">Coach</SectionLabel>
            <h1 className="mt-3 text-4xl font-semibold leading-[0.95] tracking-[-0.04em] sm:text-6xl">
              Ask the <span className="text-orange">coach.</span>
            </h1>
            <p className="mt-3 max-w-md text-sm text-muted-foreground">
              Your profile, targets, and training history are already in the room.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
              <SheetTrigger asChild>
                <button className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground lg:hidden">
                  <History className="h-3.5 w-3.5" /> Recents
                </button>
              </SheetTrigger>
              <SheetContent side="left" className="w-[85vw] max-w-80 overflow-y-auto overscroll-contain p-0">
                <SheetHeader className="border-b border-border px-5 py-4">
                  <SheetTitle className="flex items-center gap-2 text-base">
                    <History className="h-4 w-4" /> Recents
                  </SheetTitle>
                </SheetHeader>
                <div className="space-y-4 p-4">
                  {sessionList}
                  {sidebarInfo}
                </div>
              </SheetContent>
            </Sheet>
            <Sheet open={todayOpen} onOpenChange={setTodayOpen}>
              <SheetTrigger asChild>
                <button className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground lg:hidden">
                  <Flame className="h-3.5 w-3.5" /> Today
                </button>
              </SheetTrigger>
              <SheetContent side="right" className="w-[85vw] max-w-80 overflow-y-auto overscroll-contain p-0">
                <SheetHeader className="border-b border-border px-5 py-4">
                  <SheetTitle className="flex items-center gap-2 text-base">
                    <Flame className="h-4 w-4" /> Today
                  </SheetTitle>
                </SheetHeader>
                <div className="space-y-4 p-4">{sidebarInfo}</div>
              </SheetContent>
            </Sheet>
            <button
              onClick={newSession}
              className="inline-flex items-center gap-2 rounded-full bg-foreground px-4 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-background"
            >
              <Plus className="h-3.5 w-3.5 text-orange" /> New
            </button>
          </div>
        </div>

        <div className="mt-8 grid items-start gap-4 pb-4 lg:grid-cols-[0.24fr_0.52fr_0.24fr]">
          <aside className="sticky top-6 hidden max-h-[calc(100vh-3rem)] overflow-y-auto overscroll-contain rounded-[1.75rem] border border-border bg-card p-4 lg:block">
            <SectionLabel className="px-2">Conversations</SectionLabel>
            <div className="mt-4">{sessionList}</div>
          </aside>

          <section className="flex min-h-[420px] flex-col overflow-hidden rounded-[2rem] border border-border bg-card max-lg:h-[calc(100dvh-15rem)] lg:min-h-[540px]">
            <div className="flex items-center justify-between border-b border-border px-5 py-4 sm:px-6">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-ink">
                  <Sparkles className="h-4 w-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold">FitMentor Coach</p>
                  <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-orange" /> Online
                  </p>
                </div>
              </div>
              <span className="hidden text-[10px] uppercase tracking-[0.14em] text-muted-foreground sm:block">
                {messages.length} messages
              </span>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-6 sm:px-6">
              {messages.length === 0 ? (
                <div className="mx-auto max-w-lg">
                  <p className="text-2xl font-medium leading-snug tracking-[-0.02em] sm:text-3xl">
                    What do you want to fix this week?
                  </p>
                  <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                    Training, food, recovery, or the week you just missed. Start with one of
                    these or type your own.
                  </p>
                  <div className="mt-6 grid gap-2 sm:grid-cols-2">
                    {starters.map((s) => (
                      <button
                        key={s}
                        onClick={() => send(s)}
                        className="rounded-2xl border border-border px-4 py-3 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {messages.map((m, i) => (
                    <div
                      key={i}
                      className={m.role === "user" ? "flex justify-end" : "flex justify-start"}
                    >
                      {m.role === "assistant" ? (
                        <div className="min-w-0 max-w-[92%] rounded-2xl rounded-bl-md bg-secondary px-4 py-3 sm:max-w-[85%]">
                          <p className="label-micro mb-2 text-orange">Coach</p>
                          {m.content || !loading ? (
                            <>
                              <div className="space-y-2 text-sm leading-relaxed [&_code]:rounded [&_code]:bg-background [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_table]:block [&_table]:overflow-x-auto [&_img]:max-w-full [&_a]:break-all [&_p]:leading-relaxed [&_strong]:font-semibold [&_ul]:list-disc [&_ul]:pl-5">
                                <ReactMarkdown>{m.content}</ReactMarkdown>
                              </div>
                              <div className="mt-1 flex justify-end">
                                <button
                                  onClick={() => shareMessage(m.content)}
                                  aria-label="Share this coach message"
                                  className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-orange"
                                >
                                  <Share2 className="h-4 w-4" />
                                </button>
                              </div>
                            </>
                          ) : (
                            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-orange" />
                              {pendingStatus}
                              {slowHint ? " — still working, first use can take a minute" : ""}
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-foreground px-4 py-3 text-sm leading-relaxed text-background">
                          {m.attachments?.length ? (
                            <div className="mb-2 space-y-2">
                              {m.attachments.map((att, ai) =>
                                att.kind === "image" && att.previewUrl ? (
                                  <img
                                    key={ai}
                                    src={att.previewUrl}
                                    alt={att.label}
                                    className="max-h-64 w-auto rounded-xl"
                                  />
                                ) : att.kind === "audio" && att.previewUrl ? (
                                  <VoicePlayer key={ai} src={att.previewUrl} label={att.label} />
                                ) : (
                                  <div
                                    key={ai}
                                    className="flex items-center gap-2 rounded-xl border border-current/25 bg-background/10 px-3 py-2"
                                  >
                                    <FileText className="h-5 w-5 shrink-0" />
                                    <div className="min-w-0">
                                      <p className="truncate text-xs font-semibold">
                                        {att.fileName ?? att.label}
                                      </p>
                                      <p className="text-[11px] opacity-70">
                                        {[att.label, formatDuration(att.durationSec), formatFileSize(att.fileSize)]
                                          .filter(Boolean)
                                          .join(" · ")}
                                      </p>
                                    </div>
                                  </div>
                                ),
                              )}
                            </div>
                          ) : null}
                          {m.content && m.content !== summarizeAttachments(m.attachments ?? [])
                            ? m.content
                            : null}
                        </div>
                      )}
                    </div>
                  ))}
                  <div ref={endRef} />
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                send(input);
              }}
              className="border-t border-border p-3 sm:p-4"
            >
              <div className="flex items-center gap-2 rounded-full border border-border bg-background p-1.5 pl-4">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-orange" />
                <input
                  id="coach-message"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask your coach…"
                  className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm"
                />
                <label
                  className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground sm:h-9 sm:w-9"
                  aria-label="Attach image, audio or PDF"
                  title={attachLocked ? "Photo attachments are a Pro feature" : "Attach a photo, voice note or PDF"}
                  onClick={(event) => {
                    if (attachLocked) {
                      event.preventDefault();
                      openPaywallPro();
                    }
                  }}
                >
                  <Paperclip className="h-4 w-4" />
                  <input
                    id="coach-attach-input"
                    type="file"
                    accept="image/*,audio/*,application/pdf"
                    multiple
                    className="sr-only"
                    disabled={uploading || loading}
                    onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      void (async () => {
                        for (const file of files) await attachBlob(file, file.name);
                      })();
                      event.currentTarget.value = "";
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    if (attachLocked) {
                      openPaywallPro();
                      return;
                    }
                    void toggleRecording();
                  }}
                  disabled={loading}
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors sm:h-9 sm:w-9 ${
                    recording ? "bg-orange text-ink" : "text-muted-foreground hover:text-foreground"
                  }`}
                  aria-label={
                    attachLocked
                      ? "Voice notes are a Pro feature"
                      : recording
                        ? "Stop recording"
                        : "Record a voice note"
                  }
                  title={attachLocked ? "Voice notes are a Pro feature" : recording ? "Stop recording" : "Record a voice note"}
                >
                  {recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
                <button
                  type="submit"
                  disabled={loading || uploading || (!input.trim() && attachments.length === 0)}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-orange text-ink transition-transform hover:scale-105 disabled:opacity-40 sm:h-9 sm:w-9"
                  aria-label="Send message"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              </div>
              {uploading || recording || attachments.length > 0 ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 px-2">
                  {recording ? (
                    <span className="text-xs font-semibold text-orange">Recording… tap stop to attach</span>
                  ) : null}
                  {uploading ? (
                    <span className="text-xs text-muted-foreground">
                      Uploading your {uploadKind ?? "file"}…
                    </span>
                  ) : null}
                  {attachments.map((attachment, index) => (
                    <span
                      key={`${attachment.key}-${index}`}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-secondary py-1 pl-2 pr-1 text-xs font-medium"
                    >
                      {attachment.kind === "image" ? (
                        <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                      ) : attachment.kind === "audio" ? (
                        <Mic className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="min-w-0 leading-tight">
                        <span className="block truncate">
                          {attachment.fileName ?? attachment.label}
                        </span>
                        <span className="block text-[10px] text-muted-foreground">
                          {[attachment.label, formatDuration(attachment.durationSec), formatFileSize(attachment.fileSize)]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${attachment.label} attachment`}
                        onClick={() => {
                          if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
                          setAttachments((prev) => prev.filter((_, i) => i !== index));
                        }}
                        className="shrink-0 rounded-full p-2.5 text-muted-foreground hover:text-foreground"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <p className="mt-2 px-2 text-[11px] text-muted-foreground">
                Attachments are processed once by FitMentor AI, then deleted.
              </p>
            </form>
          </section>

          <aside className="hidden lg:block">
            <div className="sticky top-6 max-h-[calc(100vh-3rem)] overflow-y-auto overscroll-contain">{sidebarInfo}</div>
          </aside>
        </div>
      </div>

      {share ? (
        <SharePostDialog
          open
          onOpenChange={(open) => {
            if (!open) setShare(null);
          }}
          card={share.card}
          caption={share.caption}
        />
      ) : null}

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
