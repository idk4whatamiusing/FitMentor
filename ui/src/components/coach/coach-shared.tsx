import { useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { AiAttachment } from "@/services/ai-media";

export type LocalAttachment = AiAttachment & {
  label: string;
  previewUrl?: string;
  fileName?: string;
  fileSize?: number;
  durationSec?: number;
};

export type Msg = {
  role: "user" | "assistant";
  content: string;
  attachments?: LocalAttachment[];
};

export function attachmentKindLabel(kind: string): string {
  return kind === "audio"
    ? "Voice note"
    : kind === "image"
      ? "Photo"
      : kind === "pdf"
        ? "PDF"
        : "Attachment";
}

export function summarizeAttachments(list: Array<{ kind: string }>): string {
  const labels = [...new Set(list.map((a) => attachmentKindLabel(a.kind)))];
  if (labels.length === 0) return "Attachment";
  if (labels.length <= 2) return labels.join(" + ");
  return `${list.length} attachments`;
}

export function formatFileSize(bytes?: number): string | undefined {
  if (!bytes) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(seconds?: number): string | undefined {
  if (!seconds || seconds <= 0) return undefined;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Minimal voice-note player that sits directly on the bubble background. */
export function VoicePlayer({ src, label }: { src: string; label: string }) {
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
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange text-white transition-transform hover:scale-105"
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

export type QuotaWindow = { window: string; used: number; limit: number; reset_at: number };

export type QuotaInfo = {
  used: number;
  limit: number;
  tier?: string;
  windows?: QuotaWindow[];
  resetAt?: number | null;
};

export const WINDOW_LABELS: Record<string, string> = {
  "5h": "5 hours",
  week: "This week",
  month: "This month",
};

export const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function windowResetLabel(w: QuotaWindow): string {
  const d = new Date(w.reset_at * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  if (w.window === "5h") return `resets ${hh}:${mm} UTC`;
  if (w.window === "week") return `resets ${WEEKDAY_SHORT[d.getUTCDay()]} ${hh}:${mm} UTC`;
  return `resets ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}`;
}

export type SessionListItem = {
  id: string;
  title: string;
  messageCount: number;
};

export const FALLBACK_STARTERS = [
  "Plan a full day of meals around my protein target",
  "Review my workout plan and fix what's missing",
  "My weight isn't changing — what should I check first?",
  "Give me a short workout for a busy day",
  "High-protein meals on my budget — what can I eat today?",
];

export const COACH_TIPS = [
  "Sleep is a training day too: 7–9 hours protects tomorrow's workout quality.",
  "Anchor protein at every meal — dal, eggs, paneer, soya or chicken — instead of one big serving.",
  "Leave 1–2 reps in reserve on most sets; progress when form stays clean.",
  "A 10-minute walk after meals blunts glucose spikes and adds up fast.",
  "Keep lights low and screens away for the last 30 minutes before bed.",
];
