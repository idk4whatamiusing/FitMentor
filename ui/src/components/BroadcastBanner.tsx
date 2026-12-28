import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { X } from "lucide-react";
import { proxyLatestBroadcast } from "@/services/api-proxy";
import type { AdminBroadcast } from "@/utils/admin";

const DISMISSED_KEY = "fitmentor.broadcast.dismissed.v1";

export function BroadcastBanner() {
  const fetchLatest = useServerFn(proxyLatestBroadcast);
  const [broadcast, setBroadcast] = useState<AdminBroadcast | null>(null);

  useEffect(() => {
    let active = true;
    fetchLatest()
      .then((data) => {
        const latest = data?.broadcast ?? null;
        if (!active || !latest) return;
        let dismissed = "";
        try {
          dismissed = localStorage.getItem(DISMISSED_KEY) ?? "";
        } catch {
          dismissed = "";
        }
        if (dismissed !== latest.id) setBroadcast(latest);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!broadcast) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, broadcast.id);
    } catch {
      // storage unavailable — just hide for this session
    }
    setBroadcast(null);
  };

  return (
    <div className="sticky top-0 z-40 flex items-center justify-center gap-3 bg-ink px-4 py-2 text-cream">
      <p className="min-w-0 flex-1 text-center text-xs font-medium">{broadcast.text}</p>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss announcement"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-cream/70 transition-colors hover:text-cream"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
