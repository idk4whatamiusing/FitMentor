import { Loader2, MessageSquare, Pencil, Plus, Trash2 } from "lucide-react";
import { cn } from "@/utils/cn";
import type { SessionListItem } from "./coach-shared";

export function CoachSessionList({
  sessions,
  sessionsLoading,
  activeId,
  newSession,
  switchSession,
  renameSession,
  removeSession,
}: {
  sessions: SessionListItem[];
  sessionsLoading: boolean;
  activeId: string | null;
  newSession: () => void | Promise<void>;
  switchSession: (id: string) => void | Promise<void>;
  renameSession: (id: string) => void | Promise<void>;
  removeSession: (e: React.MouseEvent, id: string) => void | Promise<void>;
}) {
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

  return sessionList;
}
