import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { MobileShell } from "@/components/MobileShell";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Flame, History, Plus } from "lucide-react";
import { toast } from "sonner";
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
import {
  getPlanName,
  tierRank,
  loadSubscription,
  saveSubscription,
  type PlanTier,
} from "@/utils/subscription";
import { useProfile, calcTargets, GOAL_LABEL } from "@/utils/profile";
import { last7, computeStreak, mergeServerLogs } from "@/utils/habits";
import { fetchLogRange, fetchSubscription } from "@/services/sync";

export const Route = createFileRoute("/coach")({
  head: () => ({ meta: [{ title: "Coach — FitMentor" }] }),
  component: Coach,
});

import {
  FALLBACK_STARTERS,
  attachmentKindLabel,
  summarizeAttachments,
  type LocalAttachment,
  type Msg,
  type QuotaInfo,
  type QuotaWindow,
  type SessionListItem,
} from "@/components/coach/coach-shared";
import { CoachSessionList } from "@/components/coach/CoachSessionList";
import { CoachSidebarInfo } from "@/components/coach/CoachSidebarInfo";
import { CoachConversation } from "@/components/coach/CoachConversation";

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
      const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
      const name = fileName ?? (attachment.kind === "audio" ? `voice-note.${ext}` : label);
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
              <SheetContent
                side="left"
                className="w-[85vw] max-w-80 overflow-y-auto overscroll-contain p-0"
              >
                <SheetHeader className="border-b border-border px-5 py-4">
                  <SheetTitle className="flex items-center gap-2 text-base">
                    <History className="h-4 w-4" /> Recents
                  </SheetTitle>
                </SheetHeader>
                <div className="space-y-4 p-4">
                  <CoachSessionList
                    sessions={sessions}
                    sessionsLoading={sessionsLoading}
                    activeId={activeId}
                    newSession={newSession}
                    switchSession={switchSession}
                    renameSession={renameSession}
                    removeSession={removeSession}
                  />
                  <CoachSidebarInfo
                    quota={quota}
                    pillSub={pillSub}
                    sessions={sessions}
                    profile={profile}
                    weekLogsVersion={logsVersion}
                    loading={loading}
                    uploading={uploading}
                    recording={recording}
                    toggleRecording={toggleRecording}
                    onOpenPaywall={() => {
                      setPaywallTier(null);
                      setPaywallOpen(true);
                    }}
                  />
                </div>
              </SheetContent>
            </Sheet>
            <Sheet open={todayOpen} onOpenChange={setTodayOpen}>
              <SheetTrigger asChild>
                <button className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground lg:hidden">
                  <Flame className="h-3.5 w-3.5" /> Today
                </button>
              </SheetTrigger>
              <SheetContent
                side="right"
                className="w-[85vw] max-w-80 overflow-y-auto overscroll-contain p-0"
              >
                <SheetHeader className="border-b border-border px-5 py-4">
                  <SheetTitle className="flex items-center gap-2 text-base">
                    <Flame className="h-4 w-4" /> Today
                  </SheetTitle>
                </SheetHeader>
                <div className="space-y-4 p-4">
                  <CoachSidebarInfo
                    quota={quota}
                    pillSub={pillSub}
                    sessions={sessions}
                    profile={profile}
                    weekLogsVersion={logsVersion}
                    loading={loading}
                    uploading={uploading}
                    recording={recording}
                    toggleRecording={toggleRecording}
                    onOpenPaywall={() => {
                      setPaywallTier(null);
                      setPaywallOpen(true);
                    }}
                  />
                </div>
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
            <div className="mt-4">
              <CoachSessionList
                sessions={sessions}
                sessionsLoading={sessionsLoading}
                activeId={activeId}
                newSession={newSession}
                switchSession={switchSession}
                renameSession={renameSession}
                removeSession={removeSession}
              />
            </div>
          </aside>

          <CoachConversation
            messages={messages}
            loading={loading}
            uploading={uploading}
            slowHint={slowHint}
            pendingStatus={pendingStatus}
            shareMessage={shareMessage}
            starters={starters}
            send={send}
            input={input}
            setInput={setInput}
            attachLocked={attachLocked}
            openPaywallPro={openPaywallPro}
            attachBlob={attachBlob}
            toggleRecording={toggleRecording}
            recording={recording}
            uploadKind={uploadKind}
            attachments={attachments}
            setAttachments={setAttachments}
            endRef={endRef}
          />

          <aside className="hidden lg:block">
            <div className="sticky top-6 max-h-[calc(100vh-3rem)] overflow-y-auto overscroll-contain">
              <CoachSidebarInfo
                quota={quota}
                pillSub={pillSub}
                sessions={sessions}
                profile={profile}
                weekLogsVersion={logsVersion}
                loading={loading}
                uploading={uploading}
                recording={recording}
                toggleRecording={toggleRecording}
                onOpenPaywall={() => {
                  setPaywallTier(null);
                  setPaywallOpen(true);
                }}
              />
            </div>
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
