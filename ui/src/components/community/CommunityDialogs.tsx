import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowUp,
  Bell,
  Check,
  Flame,
  Loader,
  MessageCircle,
  Paperclip,
  Repeat2,
  Send,
  UserPlus,
  Vote,
  X,
} from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/utils/cn";
import { calcTargets, GOAL_LABEL } from "@/utils/profile";
import { last7 } from "@/utils/habits";
import type { Profile } from "@fitmentor/shared";
import type {
  CommunityMeta,
  CommunityNotification,
  DmConversation,
  DmMessage,
  StreakLeaderboardRow,
  UploadedMedia,
} from "@/utils/community";
import type { Tab } from "./community-shared";

export function CommunityNotificationsDialog({
  showNotifications,
  setShowNotifications,
  loadNotifications,
  unreadCount,
  markAllRead,
  notifLoading,
  notifications,
}: {
  showNotifications: boolean;
  setShowNotifications: (open: boolean) => void;
  loadNotifications: () => void;
  unreadCount: number;
  markAllRead: () => void;
  notifLoading: boolean;
  notifications: CommunityNotification[];
}) {
  return (
    <Dialog
      open={showNotifications}
      onOpenChange={(o) => {
        setShowNotifications(o);
        if (o) loadNotifications();
      }}
    >
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:rounded-[2rem]">
        <div className="p-4 sm:p-5">
          {showNotifications ? (
            <div>
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold">Notifications</p>
                <div className="flex items-center gap-2">
                  {unreadCount > 0 ? (
                    <button
                      onClick={markAllRead}
                      className="rounded-full border border-border px-3 py-1 text-[11px] font-semibold text-orange transition-colors hover:border-orange"
                    >
                      Mark all read
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setShowNotifications(false)}
                    aria-label="Close notifications"
                    className="flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              {notifLoading ? (
                <p
                  role="status"
                  className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground"
                >
                  <Loader className="h-4 w-4 animate-spin text-orange" />
                  Loading notifications…
                </p>
              ) : notifications.length === 0 ? (
                <div className="py-8 text-center">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-secondary">
                    <Bell className="h-5 w-5 text-muted-foreground" />
                  </div>
                  <p className="mt-3 text-sm font-medium">No notifications yet</p>
                  <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-muted-foreground">
                    When someone replies to you or reshares your post, it will show up here.
                  </p>
                </div>
              ) : (
                <div className="mt-2 space-y-1">
                  {notifications.slice(0, 10).map((n) => (
                    <div
                      key={n.id}
                      className={cn(
                        "flex items-center gap-2 rounded-xl px-3 py-2 text-xs",
                        !n.read && "bg-orange/5",
                      )}
                    >
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-secondary">
                        {n.type === "like" ? (
                          <ArrowUp className="h-3 w-3 text-orange" />
                        ) : n.type === "follow" ? (
                          <UserPlus className="h-3 w-3 text-orange" />
                        ) : n.type === "reply" ? (
                          <MessageCircle className="h-3 w-3 text-orange" />
                        ) : (
                          <Repeat2 className="h-3 w-3 text-orange" />
                        )}
                      </span>
                      <span className="text-muted-foreground">
                        <span className="font-semibold text-foreground">
                          {n.actor_name ||
                            String(n.actor_id ?? "")
                              .split(":")
                              .pop()}
                        </span>{" "}
                        {n.type === "like"
                          ? "upvoted your post"
                          : n.type === "follow"
                            ? "started following you"
                            : n.type === "reply"
                              ? "replied to your post"
                              : "reshared your post"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CommunityDmDialog({
  dmPartner,
  setDmPartner,
  tab,
  dmMessages,
  userId,
  dmLocked,
  dmInput,
  setDmInput,
  dmSending,
  sendDm,
}: {
  dmPartner: { userId: string; name: string; avatarUrl: string | null } | null;
  setDmPartner: (value: { userId: string; name: string; avatarUrl: string | null } | null) => void;
  tab: Tab;
  dmMessages: DmMessage[];
  userId: string;
  dmLocked: boolean;
  dmInput: string;
  setDmInput: (value: string) => void;
  dmSending: boolean;
  sendDm: () => void | Promise<void>;
}) {
  return (
    <Dialog
      open={!!dmPartner}
      onOpenChange={(o) => {
        if (!o) setDmPartner(null);
      }}
    >
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
        {tab === "messages" && dmPartner ? (
          <div className="mt-4 rounded-2xl border border-border bg-background p-4">
            <button
              type="button"
              onClick={() => setDmPartner(null)}
              className="flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> All messages
            </button>
            <div className="mt-3 flex items-center gap-3">
              <Avatar
                url={dmPartner.avatarUrl}
                name={dmPartner.name}
                className="h-10 w-10"
                textClassName="text-sm"
              />
              <p className="text-sm font-semibold">{dmPartner.name}</p>
            </div>
            <div className="mt-4 max-h-[52vh] space-y-2.5 overflow-y-auto pr-1">
              {dmMessages.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  No messages yet — say hi to {dmPartner.name.split(" ")[0]}.
                </p>
              ) : (
                dmMessages.map((m) => {
                  const mine = m.sender_id === userId;
                  return (
                    <div key={m.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
                      <div
                        className={cn(
                          "max-w-[80%] rounded-2xl px-3.5 py-2.5",
                          mine ? "bg-orange text-white" : "bg-secondary text-foreground",
                        )}
                      >
                        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                          {m.text}
                        </p>
                        <p
                          className={cn(
                            "mt-1 text-right text-[10px] tabular-nums",
                            mine ? "text-ink/60" : "text-muted-foreground",
                          )}
                        >
                          {m.created_at.slice(11, 16)}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            {dmLocked ? (
              <p className="mt-4 rounded-2xl border border-border bg-secondary/60 px-4 py-3 text-center text-xs text-muted-foreground">
                You need to follow each other to chat. Follow again to continue this conversation.
              </p>
            ) : (
              <form
                className="mt-4 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendDm();
                }}
              >
                <input
                  value={dmInput}
                  onChange={(e) => setDmInput(e.target.value)}
                  maxLength={1000}
                  placeholder="Message…"
                  aria-label="Message"
                  className="min-h-11 min-w-0 flex-1 rounded-full border border-border bg-background px-4 text-base outline-none sm:text-sm focus:border-orange"
                />
                <button
                  type="submit"
                  disabled={dmSending || !dmInput.trim()}
                  aria-label="Send message"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-orange text-white transition-transform hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function CommunityLeaderboardDialog({
  lbDialogOpen,
  setLbDialogOpen,
  lbLoading,
  lbRows,
  lbError,
  loadLeaderboard,
  openAuthor,
  lbMyRank,
  lbMyStreak,
}: {
  lbDialogOpen: boolean;
  setLbDialogOpen: (open: boolean) => void;
  lbLoading: boolean;
  lbRows: StreakLeaderboardRow[];
  lbError: string | null;
  loadLeaderboard: () => void | Promise<void>;
  openAuthor: (
    userId: string,
    fallbackName?: string,
    kind?: "posts" | "comments" | "upvoted" | "following" | "followers",
  ) => void | Promise<void>;
  lbMyRank: number | null;
  lbMyStreak: number;
}) {
  return (
    <Dialog open={lbDialogOpen} onOpenChange={setLbDialogOpen}>
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
        <div className="p-4 sm:p-5">
          <section aria-label="Streak leaderboard">
            <p className="flex items-center gap-2 text-base font-semibold">
              <Flame className="h-5 w-5 text-orange" /> Streak leaderboard
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Longest current streaks in the community.
            </p>
            <div className="mt-4 space-y-1">
              {lbLoading && lbRows.length === 0 ? (
                <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                  <Loader className="h-4 w-4 animate-spin text-orange" /> Loading streaks…
                </p>
              ) : lbError && lbRows.length === 0 ? (
                <div className="py-6 text-center">
                  <p role="alert" className="text-sm text-destructive">
                    {lbError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadLeaderboard()}
                    className="mt-3 rounded-full border border-border px-4 py-2 text-xs font-semibold hover:border-foreground/40"
                  >
                    Try again
                  </button>
                </div>
              ) : lbRows.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No streaks yet — log today's workout to get on the board.
                </p>
              ) : (
                lbRows.map((row) => (
                  <button
                    key={row.user_id}
                    type="button"
                    onClick={() => openAuthor(row.user_id, row.name)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors hover:bg-secondary",
                      row.is_me && "bg-orange/10",
                    )}
                  >
                    <span
                      className={cn(
                        "w-7 text-sm font-bold tabular-nums",
                        row.rank <= 3 ? "text-orange" : "text-muted-foreground",
                      )}
                    >
                      {row.rank}
                    </span>
                    <Avatar
                      url={row.avatar_url ?? null}
                      name={row.name}
                      className="h-9 w-9"
                      textClassName="text-xs"
                    />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {row.name}
                      {row.is_me ? (
                        <span className="ml-2 rounded-full bg-orange px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
                          You
                        </span>
                      ) : null}
                    </span>
                    <span className="flex items-center gap-1 text-sm font-semibold tabular-nums">
                      <Flame className="h-4 w-4 text-orange" />
                      {row.streak}d
                    </span>
                  </button>
                ))
              )}
            </div>
            {lbMyRank && lbMyRank > lbRows.length ? (
              <p className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">
                Your rank: <span className="font-semibold text-foreground">#{lbMyRank}</span> ·{" "}
                {lbMyStreak}-day streak
              </p>
            ) : null}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CommunityMessagesDialog({
  messagesOpen,
  setMessagesOpen,
  dmConversations,
  setDmPartner,
  dmError,
  loadDmConversations,
  selectTab,
}: {
  messagesOpen: boolean;
  setMessagesOpen: (open: boolean) => void;
  dmConversations: DmConversation[];
  setDmPartner: (value: { userId: string; name: string; avatarUrl: string | null } | null) => void;
  dmError: string | null;
  loadDmConversations: () => void | Promise<void>;
  selectTab: (tab: Tab) => void;
}) {
  return (
    <Dialog open={messagesOpen} onOpenChange={setMessagesOpen}>
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
        <div className="p-4 sm:p-5">
          <section aria-label="Messages">
            <p className="text-base font-semibold">Messages</p>
            <p className="mt-1 text-xs text-muted-foreground">Chat with people you follow back.</p>
            <div className="mt-4 space-y-1">
              {dmConversations.length === 0 ? (
                <div className="py-6 text-center">
                  {dmError ? (
                    <>
                      <p role="alert" className="text-sm text-destructive">
                        {dmError}
                      </p>
                      <button
                        type="button"
                        onClick={() => void loadDmConversations()}
                        className="mt-3 rounded-full border border-border px-4 py-2 text-xs font-semibold hover:border-foreground/40"
                      >
                        Try again
                      </button>
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No conversations yet. Follow each other to start chatting.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => selectTab("explore")}
                    className="mt-3 rounded-full border border-border px-4 py-2 text-xs font-semibold hover:border-foreground/40"
                  >
                    Find people to follow
                  </button>
                </div>
              ) : (
                dmConversations.map((conv) => (
                  <button
                    key={conv.user_id}
                    type="button"
                    onClick={() => {
                      setMessagesOpen(false);
                      setDmPartner({
                        userId: conv.user_id,
                        name: conv.name,
                        avatarUrl: conv.avatar_url ?? null,
                      });
                    }}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-secondary"
                  >
                    <Avatar
                      url={conv.avatar_url ?? null}
                      name={conv.name}
                      className="h-10 w-10"
                      textClassName="text-sm"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{conv.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {conv.last_text || "Say hi"}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      {conv.last_at > 0 ? (
                        <span className="text-[10px] tabular-nums text-muted-foreground">
                          {new Date(conv.last_at).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                          })}
                        </span>
                      ) : null}
                      {conv.unread > 0 ? (
                        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-orange px-1.5 text-[10px] font-bold text-white">
                          {conv.unread > 9 ? "9+" : conv.unread}
                        </span>
                      ) : null}
                    </span>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CommunityProgressDialog({
  progressOpen,
  setProgressOpen,
  myStats,
  profile,
  targets,
  weekStats,
  selectTab,
}: {
  progressOpen: boolean;
  setProgressOpen: (open: boolean) => void;
  myStats: { posts: number; likes: number; replies: number } | null;
  profile: Profile | null;
  targets: ReturnType<typeof calcTargets> | null;
  weekStats: { workouts: number; loggedDays: number; streak: number } | null;
  selectTab: (tab: Tab) => void;
}) {
  return (
    <Dialog open={progressOpen} onOpenChange={setProgressOpen}>
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:rounded-[2rem]">
        <div className="p-6 sm:p-8">
          <p className="label-micro text-muted-foreground">Your progress</p>
          <div className="mt-5 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-2xl bg-secondary/70 p-4">
              <p className="text-2xl font-semibold tabular-nums">{myStats?.posts ?? "—"}</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                Posts
              </p>
            </div>
            <div className="rounded-2xl bg-secondary/70 p-4">
              <p className="text-2xl font-semibold tabular-nums">{myStats?.likes ?? "—"}</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                Score received
              </p>
            </div>
            <div className="rounded-2xl bg-secondary/70 p-4">
              <p className="text-2xl font-semibold tabular-nums">{myStats?.replies ?? "—"}</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                Replies
              </p>
            </div>
          </div>
          {profile && targets ? (
            <p className="mt-5 flex items-center gap-1.5 text-sm text-muted-foreground">
              <Flame className="h-4 w-4 shrink-0 text-orange" />
              {GOAL_LABEL[profile.goal]} · {targets.protein}g protein/day
              {weekStats ? ` · ${weekStats.streak}-day streak` : ""}
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setProgressOpen(false);
              selectTab("mine");
            }}
            className="mt-6 w-full rounded-full bg-foreground py-2.5 text-xs font-semibold text-background"
          >
            View your posts
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CommunityWeekDialog({
  weekOpen,
  setWeekOpen,
  weekStats,
}: {
  weekOpen: boolean;
  setWeekOpen: (open: boolean) => void;
  weekStats: { workouts: number; loggedDays: number; streak: number } | null;
}) {
  return (
    <Dialog open={weekOpen} onOpenChange={setWeekOpen}>
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:rounded-[2rem]">
        <div className="p-6 sm:p-8">
          <p className="label-micro text-muted-foreground">Your week</p>
          {weekStats ? (
            <>
              <div className="mt-5 grid grid-cols-2 gap-3 text-center">
                <div className="rounded-2xl bg-secondary/70 p-4">
                  <p className="text-2xl font-semibold tabular-nums">{weekStats.workouts}</p>
                  <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    Workouts
                  </p>
                </div>
                <div className="rounded-2xl bg-secondary/70 p-4">
                  <p className="text-2xl font-semibold tabular-nums">{weekStats.loggedDays}/7</p>
                  <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    Days logged
                  </p>
                </div>
              </div>
              <div className="mt-5 space-y-1">
                {[...last7()].reverse().map((log) => (
                  <div
                    key={log.date}
                    className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm hover:bg-secondary"
                  >
                    <span className="w-20 shrink-0 font-medium tabular-nums">
                      {log.date.slice(5)}
                    </span>
                    <span
                      className={cn(
                        "flex items-center gap-1",
                        log.workoutDone ? "text-orange" : "text-muted-foreground",
                      )}
                    >
                      {log.workoutDone ? (
                        <Check className="h-4 w-4" />
                      ) : (
                        <span className="h-4 w-4" />
                      )}
                      Workout
                    </span>
                    <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                      {log.proteinG}g protein · {log.water} waters
                    </span>
                  </div>
                ))}
              </div>
              <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
                <Flame className="h-3.5 w-3.5 text-orange" /> {weekStats.streak}-day streak
              </p>
            </>
          ) : (
            <p className="mt-4 text-sm text-muted-foreground">
              Log a workout to see your week here.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CommunityComposeDialog({
  composeOpen,
  setComposeOpen,
  composerCommunity,
  setComposerCommunity,
  composerFlair,
  setComposerFlair,
  communities,
  newPost,
  setNewPost,
  pollMode,
  setPollMode,
  pollOptions,
  setPollOptions,
  attachments,
  attachFiles,
  posting,
  addPost,
}: {
  composeOpen: boolean;
  setComposeOpen: (open: boolean) => void;
  composerCommunity: string;
  setComposerCommunity: (value: string) => void;
  composerFlair: string;
  setComposerFlair: (value: string) => void;
  communities: CommunityMeta[];
  newPost: string;
  setNewPost: (value: string) => void;
  pollMode: boolean;
  setPollMode: (updater: boolean | ((prev: boolean) => boolean)) => void;
  pollOptions: string[];
  setPollOptions: (updater: string[] | ((prev: string[]) => string[])) => void;
  attachments: UploadedMedia[];
  attachFiles: (files: FileList | null) => void | Promise<void>;
  posting: boolean;
  addPost: () => void | Promise<void>;
}) {
  return (
    <Dialog open={composeOpen} onOpenChange={setComposeOpen}>
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:rounded-[2rem]">
        <div className="p-6 sm:p-8">
          <p className="label-micro text-muted-foreground">New post</p>
          <select
            value={composerCommunity}
            onChange={(e) => {
              setComposerCommunity(e.target.value);
              setComposerFlair("");
            }}
            aria-label="Post to community"
            className="mt-4 h-10 rounded-full border border-border bg-card px-3.5 text-xs font-medium text-muted-foreground outline-none"
          >
            <option value="">General</option>
            {communities
              .filter((c) => c.joined_by_me || c.id === composerCommunity)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          <textarea
            value={newPost}
            onChange={(e) => setNewPost(e.target.value)}
            placeholder={pollMode ? "Ask a question…" : "What happened today?"}
            rows={5}
            autoFocus
            className="mt-3 w-full resize-none rounded-2xl border border-border bg-background p-4 text-sm leading-relaxed outline-none focus:border-orange"
          />
          {pollMode ? (
            <div className="mt-2 space-y-1.5">
              {pollOptions.map((option, index) => (
                <div key={index} className="flex items-center gap-2">
                  <input
                    value={option}
                    onChange={(e) =>
                      setPollOptions((prev) =>
                        prev.map((o, i) => (i === index ? e.target.value : o)),
                      )
                    }
                    placeholder={`Option ${index + 1}`}
                    className="h-10 flex-1 rounded-full border border-border bg-background px-3.5 text-sm outline-none focus:border-orange"
                  />
                </div>
              ))}
            </div>
          ) : null}
          {attachments.length > 0 ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {attachments.length} media attached
            </p>
          ) : null}
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPollMode((prev) => !prev)}
              aria-pressed={pollMode}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold transition-colors",
                pollMode
                  ? "border-orange text-orange"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              <Vote className="h-3.5 w-3.5" /> Poll
            </button>
            <input
              id="compose-popup-file"
              type="file"
              accept="image/*,audio/*,video/*,application/pdf"
              multiple
              className="hidden"
              onChange={(event) => {
                void attachFiles(event.target.files);
                event.currentTarget.value = "";
              }}
            />
            <label
              htmlFor="compose-popup-file"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
            >
              <Paperclip className="h-3.5 w-3.5" /> Media
            </label>
            <button
              type="button"
              disabled={posting || (!newPost.trim() && attachments.length === 0)}
              onClick={() => {
                void addPost();
                setComposeOpen(false);
              }}
              className="ml-auto inline-flex min-h-10 items-center rounded-full bg-orange px-6 text-sm font-semibold text-white disabled:pointer-events-none disabled:opacity-50"
            >
              {pollMode ? "Post poll" : "Post"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CommunityCueDialog({
  cueOpen,
  setCueOpen,
  exerciseCue,
}: {
  cueOpen: boolean;
  setCueOpen: (open: boolean) => void;
  exerciseCue: { name: string; tips: string; mistakes: string };
}) {
  return (
    <Dialog open={cueOpen} onOpenChange={setCueOpen}>
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:rounded-[2rem]">
        <div className="p-6 sm:p-8">
          <p className="label-micro text-muted-foreground">Exercise cue of the day</p>
          <h3 className="mt-4 text-2xl font-semibold tracking-tight">{exerciseCue.name}</h3>
          <div className="mt-5 space-y-4 text-sm leading-relaxed">
            <p>
              <span className="font-semibold text-orange">Tip:</span>{" "}
              <span className="text-muted-foreground">{exerciseCue.tips}</span>
            </p>
            <p>
              <span className="font-semibold text-orange">Watch:</span>{" "}
              <span className="text-muted-foreground">{exerciseCue.mistakes}</span>
            </p>
          </div>
          <Link
            to="/exercise/$name"
            params={{ name: exerciseCue.name }}
            onClick={() => setCueOpen(false)}
            className="mt-7 inline-flex min-h-11 items-center gap-2 rounded-full bg-foreground px-6 text-sm font-semibold text-background"
          >
            Open full exercise page
          </Link>
        </div>
      </DialogContent>
    </Dialog>
  );
}
