import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  Bell,
  Dumbbell,
  Flag,
  Flame,
  Hash,
  Heart,
  Home,
  Loader,
  MessageCircle,
  MoreHorizontal,
  Paperclip,
  PenLine,
  Repeat2,
  Search,
  Send,
  Trash2,
  TrendingUp,
  User,
  Users,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { MobileShell } from "@/components/MobileShell";
import { PageHeader } from "@/components/editorial";
import { ShareCardView } from "@/components/ShareCard";
import { cn } from "@/utils/cn";
import type {
  CommunityMedia,
  CommunityNotification,
  CommunityPost,
  ShareCard,
  UploadedMedia,
} from "@/utils/community";
import { useAuth } from "@/utils/oauth";
import { useProfile, calcTargets, GOAL_LABEL } from "@/utils/profile";
import { computeStreak, last7, mergeServerLogs } from "@/utils/habits";
import { fetchLogRange } from "@/services/sync";
import { EXERCISE_LIBRARY } from "@/utils/workouts";

export const Route = createFileRoute("/community")({
  head: () => ({ meta: [{ title: "Community — FitMentor" }] }),
  component: CommunityPage,
});

type CommunityPostView = {
  id: string;
  author: string;
  userId: string;
  text: string;
  media: CommunityMedia[];
  card?: ShareCard;
  timestamp: number;
  likedByMe: boolean;
  likes: number;
  replyCount: number;
  reshareCount: number;
  reshareId: string | null;
  parentId: string | null;
};

function toCommunityView(p: CommunityPost): CommunityPostView {
  const raw = String(p.created_at ?? "");
  const normalized = raw.replace(" ", "T").replace(/\+00$/, "+00:00");
  const parsed = new Date(normalized).getTime();
  return {
    id: p.id,
    author: p.author_name || "User",
    userId: p.user_id,
    text: p.body?.text ?? "",
    media: Array.isArray(p.body?.media) ? p.body.media : [],
    card: p.body?.card ?? undefined,
    timestamp: Number.isNaN(parsed) ? Date.now() : parsed,
    likedByMe: !!p.liked_by_me,
    likes: p.like_count ?? 0,
    replyCount: p.reply_count ?? 0,
    reshareCount: p.reshare_count ?? 0,
    reshareId: p.reshare_id ?? null,
    parentId: p.parent_id ?? null,
  };
}

function CommunityPage() {
  const user = useAuth();
  const userId = user?.sub ?? "";
  const [posts, setPosts] = useState<CommunityPostView[]>([]);
  const [tab, setTab] = useState<"feed" | "mine" | "liked">("feed");
  const [myPostsList, setMyPostsList] = useState<CommunityPostView[]>([]);
  const [likedPostsList, setLikedPostsList] = useState<CommunityPostView[]>([]);
  const [myStats, setMyStats] = useState<{ posts: number; likes: number; replies: number } | null>(
    null,
  );
  const { profile } = useProfile();
  const [weekStats, setWeekStats] = useState<{ workouts: number; loggedDays: number; streak: number } | null>(
    null,
  );
  const [newPost, setNewPost] = useState("");
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<CommunityPostView[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [notifications, setNotifications] = useState<CommunityNotification[]>([]);
  const [notifLoading, setNotifLoading] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [resharing, setResharing] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<UploadedMedia[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadFeed = useCallback(async () => {
    try {
      setLoading(true);
      const { community } = await import("@/utils/community");
      const data = await community.feed(undefined, 30);
      setPosts(data.feed.map(toCommunityView));
    } catch {
      // Silently keep the previous feed on transient errors.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFeed();
  }, [loadFeed]);

  const loadMine = useCallback(async (showLoading = true) => {
    try {
      if (showLoading) setLoading(true);
      const { community } = await import("@/utils/community");
      const data = await community.myPosts(30);
      const mapped = data.myPosts.map(toCommunityView);
      setMyPostsList(mapped);
      setMyStats({
        posts: mapped.length,
        likes: mapped.reduce((n, p) => n + p.likes, 0),
        replies: mapped.reduce((n, p) => n + p.replyCount, 0),
      });
    } catch {
      // keep previous lists on transient errors
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  const loadLiked = useCallback(async () => {
    try {
      setLoading(true);
      const { community } = await import("@/utils/community");
      const data = await community.myLikedPosts(30);
      setLikedPostsList(data.myLikedPosts.map(toCommunityView));
    } catch {
      // keep previous list on transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMine(false);
  }, [loadMine]);

  useEffect(() => {
    let active = true;
    (async () => {
      const compute = () => {
        const week = last7();
        setWeekStats({
          workouts: week.filter((l) => l.workoutDone).length,
          loggedDays: week.filter((l) => l.workoutDone || l.water >= 6 || l.proteinG > 0).length,
          streak: computeStreak(),
        });
      };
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
      if (active) compute();
    })();
    return () => {
      active = false;
    };
  }, []);

  const selectTab = (next: "feed" | "mine" | "liked") => {
    setTab(next);
    setIsSearching(false);
    setSearchQuery("");
    setSearchResults([]);
    if (next === "mine") void loadMine();
    if (next === "liked") void loadLiked();
  };

  const mapEverywhere = (fn: (p: CommunityPostView) => CommunityPostView) => {
    setPosts((prev) => prev.map(fn));
    setMyPostsList((prev) => prev.map(fn));
    setLikedPostsList((prev) => prev.map(fn));
  };

  const mediaRefreshAt = useRef(0);
  const refreshMedia = useCallback(() => {
    const now = Date.now();
    if (now - mediaRefreshAt.current < 60_000) return;
    mediaRefreshAt.current = now;
    loadFeed();
  }, [loadFeed]);

  const loadNotifications = async () => {
    setNotifLoading(true);
    try {
      const { community } = await import("@/utils/community");
      const [notifData, countData] = await Promise.all([
        community.notifications(20),
        community.unreadNotificationCount(),
      ]);
      setNotifications(notifData.notifications);
      setUnreadCount(countData.unreadNotificationCount);
    } catch {
      // ignore
    } finally {
      setNotifLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { community } = await import("@/utils/community");
        const countData = await community.unreadNotificationCount();
        if (active) setUnreadCount(countData.unreadNotificationCount);
      } catch {
        // badge stays at 0 on transient errors
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const attachFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const remaining = 4 - attachments.length;
    if (remaining <= 0) {
      toast.error("You can attach up to 4 files.");
      return;
    }
    setUploading(true);
    try {
      const { uploadMedia } = await import("@/utils/community");
      const uploaded: UploadedMedia[] = [];
      for (const file of Array.from(files).slice(0, remaining)) {
        uploaded.push(await uploadMedia(file));
      }
      acceptAttachments(uploaded);
    } catch (error) {
      showUploadError(error);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const acceptAttachments = (uploaded: UploadedMedia[]) => {
    setAttachments((prev) => [...prev, ...uploaded].slice(0, 4));
    toast.success(uploaded.length === 1 ? "Media attached" : `${uploaded.length} files attached`);
  };

  const showUploadError = (error: unknown) => {
    const message = error instanceof Error ? error.message : "Upload failed";
    toast.error(
      message === "media_not_configured" ? "Media uploads are not configured yet." : message,
    );
  };

  const attachNative = async () => {
    const remaining = 4 - attachments.length;
    if (remaining <= 0) {
      toast.error("You can attach up to 4 files.");
      return;
    }
    setUploading(true);
    try {
      const { pickNativeMedia, uploadNativeMedia } = await import("@/utils/community");
      const picked = await pickNativeMedia();
      if (picked.length === 0) return;
      if (picked.length > remaining) {
        toast.error(`You can attach ${remaining} more ${remaining === 1 ? "file" : "files"}.`);
      }
      const uploaded: UploadedMedia[] = [];
      for (const file of picked.slice(0, remaining)) {
        uploaded.push(await uploadNativeMedia(file));
      }
      if (uploaded.length > 0) acceptAttachments(uploaded);
    } catch (error) {
      if (error instanceof Error && /cancel/i.test(error.message)) return;
      showUploadError(error);
    } finally {
      setUploading(false);
    }
  };

  const openMediaPicker = async () => {
    const { isNativePlatform } = await import("@/utils/community");
    if (isNativePlatform()) {
      await attachNative();
    } else {
      fileInputRef.current?.click();
    }
  };

  const addPost = async () => {
    if (!newPost.trim() && attachments.length === 0) return;
    setPosting(true);
    try {
      const { community } = await import("@/utils/community");
      const result = await community.createPost(newPost.trim(), attachments);
      const created = toCommunityView(result.createPost);
      setPosts((prev) => [created, ...prev]);
      setMyPostsList((prev) => [created, ...prev]);
      setMyStats((prev) => (prev ? { ...prev, posts: prev.posts + 1 } : prev));
      setNewPost("");
      setAttachments([]);
      toast.success("Posted");
    } catch {
      toast.error("Failed to post");
    }
    setPosting(false);
  };

  const toggleLike = async (postId: string) => {
    try {
      const { community } = await import("@/utils/community");
      const result = await community.toggleLike(postId);
      mapEverywhere((p) =>
        p.id === postId
          ? { ...p, likedByMe: result.toggleLike.liked, likes: result.toggleLike.count }
          : p,
      );
      if (!result.toggleLike.liked) {
        setLikedPostsList((prev) => prev.filter((p) => p.id !== postId));
      }
    } catch {
      // ignore
    }
  };

  const addReply = async (postId: string) => {
    if (!replyText.trim()) return;
    try {
      const { community } = await import("@/utils/community");
      await community.replyToPost(postId, replyText.trim(), []);
      mapEverywhere((p) => (p.id === postId ? { ...p, replyCount: p.replyCount + 1 } : p));
      setReplyText("");
      setReplyTo(null);
      toast.success("Replied");
    } catch {
      toast.error("Failed to reply");
    }
  };

  const reshare = async (postId: string) => {
    setResharing(postId);
    try {
      const { community } = await import("@/utils/community");
      const result = await community.resharePost(postId);
      const reshared = toCommunityView(result.resharePost);
      setPosts((prev) => [reshared, ...prev]);
      setMyPostsList((prev) => [reshared, ...prev]);
      setMyStats((prev) => (prev ? { ...prev, posts: prev.posts + 1 } : prev));
      toast.success("Reshared");
    } catch {
      toast.error("Failed to reshare");
    }
    setResharing(null);
  };

  const handleSearch = async (override?: string) => {
    const q = (override ?? searchQuery).trim();
    if (!q) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }
    setSearchQuery(q);
    setIsSearching(true);
    try {
      const { community } = await import("@/utils/community");
      const data = await community.search(q);
      setSearchResults(data.search.map(toCommunityView));
    } catch {
      setSearchResults([]);
    }
  };

  const deletePost = async (postId: string) => {
    try {
      const { community } = await import("@/utils/community");
      await community.deletePost(postId);
      setPosts((prev) => prev.filter((p) => p.id !== postId));
      setMyPostsList((prev) => prev.filter((p) => p.id !== postId));
      setLikedPostsList((prev) => prev.filter((p) => p.id !== postId));
      toast.success("Deleted");
    } catch {
      toast.error("Failed to delete");
    }
    setMenuOpen(null);
  };

  const reportPost = async (postId: string) => {
    try {
      const { community } = await import("@/utils/community");
      await community.reportPost(postId, "Reported by user");
      toast.success("Reported");
    } catch {
      toast.error("Failed to report");
    }
    setMenuOpen(null);
  };

  const blockUser = async (blockedId: string) => {
    try {
      const { community } = await import("@/utils/community");
      await community.blockUser(blockedId);
      setPosts((prev) => prev.filter((p) => p.userId !== blockedId));
      setMyPostsList((prev) => prev.filter((p) => p.userId !== blockedId));
      setLikedPostsList((prev) => prev.filter((p) => p.userId !== blockedId));
      toast.success("User blocked");
    } catch {
      toast.error("Failed to block");
    }
    setMenuOpen(null);
  };

  const markAllRead = async () => {
    try {
      const { community } = await import("@/utils/community");
      await community.markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      setUnreadCount(0);
    } catch {
      // ignore
    }
  };

  const displayPosts = isSearching
    ? searchResults
    : tab === "mine"
      ? myPostsList
      : tab === "liked"
        ? likedPostsList
        : posts;

  const displayName = user?.email ? user.email.split("@")[0] : "User";
  const nowMs = Date.now();
  const trending = posts
    .filter((p) => !p.parentId && p.timestamp >= nowMs - 86_400_000)
    .sort(
      (a, b) =>
        b.likes * 2 + b.replyCount * 3 + b.reshareCount * 5 - (a.likes * 2 + a.replyCount * 3 + a.reshareCount * 5),
    )
    .slice(0, 5);
  const contributors = (() => {
    const byUser = new Map<string, { userId: string; author: string; posts: number; likes: number }>();
    for (const p of posts) {
      if (p.parentId) continue;
      const cur = byUser.get(p.userId) ?? { userId: p.userId, author: p.author, posts: 0, likes: 0 };
      cur.posts += 1;
      cur.likes += p.likes;
      byUser.set(p.userId, cur);
    }
    return [...byUser.values()].sort((a, b) => b.posts - a.posts || b.likes - a.likes).slice(0, 5);
  })();
  const scrollToPost = (id: string) => {
    document.getElementById(`post-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const scoreOf = (p: CommunityPostView) => p.likes * 2 + p.replyCount * 3 + p.reshareCount * 5;
  const topPost =
    posts
      .filter((p) => !p.parentId && p.timestamp >= nowMs - 7 * 86_400_000)
      .sort((a, b) => scoreOf(b) - scoreOf(a))[0] ?? null;
  const communityStats = {
    posts: posts.filter((p) => !p.parentId).length,
    likes: posts.reduce((n, p) => n + p.likes, 0),
    replies: posts.reduce((n, p) => n + p.replyCount, 0),
  };
  const topics = (() => {
    const counts = new Map<string, number>();
    for (const p of posts) {
      if (p.parentId) continue;
      for (const match of p.text.matchAll(/#[\p{L}\p{N}_]+/gu)) {
        const tag = match[0].toLowerCase();
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  })();
  const exerciseCue = EXERCISE_LIBRARY[Math.floor(nowMs / 86_400_000) % EXERCISE_LIBRARY.length];
  const targets = profile ? calcTargets(profile) : null;
  const focusComposer = () => {
    if (tab !== "feed") selectTab("feed");
    setTimeout(() => {
      composerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      composerRef.current?.focus();
    }, 60);
  };
  const focusSearch = () => {
    searchInputRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    searchInputRef.current?.focus();
  };
  const navClass = (active: boolean) =>
    `flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
      active
        ? "bg-secondary text-foreground"
        : "text-muted-foreground hover:bg-secondary hover:text-foreground"
    }`;

  return (
    <MobileShell wide>
      <div className="mx-auto w-full max-w-[1400px] px-5 pb-6 pt-8 lg:px-8 lg:pt-12">
        <PageHeader
          title="Community"
          description="Share your workouts, meals, and milestones."
          action={
            <button
              type="button"
              onClick={() => {
                setShowNotifications(!showNotifications);
                if (!showNotifications) loadNotifications();
              }}
              className="relative flex h-11 w-11 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
              aria-label="Notifications"
              aria-expanded={showNotifications}
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 ? (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange px-1 text-[9px] font-bold text-ink">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              ) : null}
            </button>
          }
        />
        <div className="mt-6 grid items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)_320px]">
          <aside className="hidden lg:block">
            <div className="sticky top-6 space-y-4">
              <section className="rounded-2xl border border-border bg-card p-4" aria-label="Your profile">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange font-wordmark text-xs text-ink">
                    {(displayName[0] ?? "U").toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">{displayName}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {user?.email ?? "Community member"}
                    </p>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-border pt-3 text-center">
                  <div>
                    <p className="text-base font-semibold">{myStats?.posts ?? "—"}</p>
                    <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Posts</p>
                  </div>
                  <div>
                    <p className="text-base font-semibold">{myStats?.likes ?? "—"}</p>
                    <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Likes received</p>
                  </div>
                  <div>
                    <p className="text-base font-semibold">{myStats?.replies ?? "—"}</p>
                    <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Replies</p>
                  </div>
                </div>
                {profile && targets ? (
                  <p className="mt-3 flex items-center gap-1.5 border-t border-border pt-3 text-xs text-muted-foreground">
                    <Flame className="h-3.5 w-3.5 shrink-0 text-orange" />
                    {GOAL_LABEL[profile.goal]} · {targets.protein}g protein/day
                    {weekStats ? ` · ${weekStats.streak}-day streak` : ""}
                  </p>
                ) : null}
              </section>

              <nav aria-label="Community views" className="space-y-1 rounded-2xl border border-border bg-card p-2">
                <button type="button" onClick={() => selectTab("feed")} className={navClass(tab === "feed" && !isSearching)}>
                  <Home className="h-4 w-4 shrink-0" /> For you
                </button>
                <button type="button" onClick={() => selectTab("mine")} className={navClass(tab === "mine" && !isSearching)}>
                  <User className="h-4 w-4 shrink-0" /> Your posts
                </button>
                <button type="button" onClick={() => selectTab("liked")} className={navClass(tab === "liked" && !isSearching)}>
                  <Heart className="h-4 w-4 shrink-0" /> Liked
                </button>
              </nav>

              <div className="space-y-1 rounded-2xl border border-border bg-card p-2">
                <button type="button" onClick={focusComposer} className={navClass(false)}>
                  <PenLine className="h-4 w-4 shrink-0" /> New post
                </button>
                <button type="button" onClick={focusSearch} className={navClass(false)}>
                  <Search className="h-4 w-4 shrink-0" /> Search
                </button>
              </div>

              <section className="rounded-2xl border border-border bg-card p-4" aria-label="Your week">
                <p className="label-micro text-muted-foreground">Your week</p>
                {weekStats ? (
                  <div className="mt-3 grid grid-cols-2 gap-2 text-center">
                    <div>
                      <p className="text-base font-semibold">{weekStats.workouts}</p>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Workouts</p>
                    </div>
                    <div>
                      <p className="text-base font-semibold">{weekStats.loggedDays}/7</p>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Days logged</p>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-muted-foreground">
                    Log a workout to see your week here.
                  </p>
                )}
              </section>

              <nav className="space-y-1 rounded-2xl border border-border bg-card p-2" aria-label="Quick links">
                <Link to="/train" className={navClass(false)}>
                  <Dumbbell className="h-4 w-4 shrink-0" /> Today's workout
                </Link>
                <Link to="/food" className={navClass(false)}>
                  <UtensilsCrossed className="h-4 w-4 shrink-0" /> Meal plan
                </Link>
                <Link to="/coach" className={navClass(false)}>
                  <MessageCircle className="h-4 w-4 shrink-0" /> Ask coach
                </Link>
              </nav>

              <section className="rounded-2xl border border-border bg-card p-4" aria-label="Trending topics">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <Hash className="h-4 w-4 text-orange" /> Trending topics
                </p>
                {topics.length > 0 ? (
                  <div className="mt-2 space-y-1">
                    {topics.map(([tag, count]) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => void handleSearch(tag)}
                        className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-secondary"
                      >
                        <span className="text-sm font-medium text-orange">{tag}</span>
                        <span className="text-xs text-muted-foreground">
                          {count} {count === 1 ? "post" : "posts"}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-muted-foreground">No hashtags in recent posts yet.</p>
                )}
              </section>
            </div>
          </aside>

          <section
            className="rounded-[2rem] border border-border bg-card p-5 sm:p-6 lg:p-8"
            aria-label="Community feed"
          >
          {showNotifications ? (
            <div className="mb-4 rounded-2xl border border-border bg-background p-4">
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
                    When someone likes, replies to, or reshares your post, it will show up here.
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
                        <Heart className="h-3 w-3 text-orange" />
                      ) : n.type === "reply" ? (
                        <MessageCircle className="h-3 w-3 text-orange" />
                      ) : (
                        <Repeat2 className="h-3 w-3 text-orange" />
                      )}
                    </span>
                    <span className="text-muted-foreground">
                      <span className="font-semibold text-foreground">
                        {n.actor_name || String(n.actor_id ?? "").split(":").pop()}
                      </span>{" "}
                      {n.type === "like"
                        ? "liked your post"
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

          <div className="flex gap-2">
            <div className="flex flex-1 items-center gap-2 rounded-full border border-border bg-background px-4">
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Search the community…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSearch();
                  if (e.key === "Escape") {
                    setSearchQuery("");
                    setSearchResults([]);
                    setIsSearching(false);
                  }
                }}
                className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            <button
              onClick={() => void handleSearch()}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-foreground text-background"
              aria-label="Search"
            >
              <Search className="h-4 w-4" />
            </button>
          </div>

          {!isSearching ? (
            <div
              className="mt-4 flex gap-1 rounded-full border border-border bg-background p-1"
              role="tablist"
              aria-label="Feed views"
            >
              {(
                [
                  ["feed", "For you"],
                  ["mine", "Your posts"],
                  ["liked", "Liked"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => selectTab(value)}
                  className={`flex-1 rounded-full py-1.5 text-xs font-semibold transition-colors ${
                    tab === value
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}

          {tab === "feed" && !isSearching ? (
            <>
              <div className="mt-4 rounded-2xl border border-border bg-background p-4">
            <p className="label-micro text-muted-foreground">New post</p>
            <textarea
              ref={composerRef}
              placeholder="What happened today?"
              value={newPost}
              onChange={(e) => setNewPost(e.target.value)}
              className="mt-2 w-full resize-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
              rows={3}
            />
            {attachments.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {attachments.map((item) => (
                  <span
                    key={item.key}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[10px] capitalize text-muted-foreground"
                  >
                    {item.kind}
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((entry) => entry.key !== item.key))
                      }
                      aria-label={`Remove ${item.kind}`}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openMediaPicker}
                  disabled={uploading || attachments.length >= 4}
                  aria-label="Attach media"
                  className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground disabled:opacity-40"
                >
                  {uploading ? (
                    <Loader className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Paperclip className="h-3.5 w-3.5" />
                  )}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,video/*,audio/*"
                  multiple
                  className="hidden"
                  onChange={(event) => attachFiles(event.target.files)}
                />
                <span className="text-[10px] text-muted-foreground">
                  {uploading
                    ? "Uploading…"
                    : attachments.length > 0
                      ? `${attachments.length} attached`
                      : "Photo, audio, or video"}
                </span>
              </div>
              <button
                onClick={addPost}
                disabled={posting || uploading || (!newPost.trim() && attachments.length === 0)}
                className="inline-flex items-center gap-2 rounded-full bg-foreground py-1.5 pl-4 pr-2 text-xs font-semibold text-background disabled:opacity-40"
              >
                {posting ? <Loader className="h-3.5 w-3.5 animate-spin" /> : "Post"}
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-orange text-ink">
                  <Send className="h-3 w-3" />
                </span>
              </button>
            </div>
              </div>
            </>
          ) : null}

          {isSearching ? (
            <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
              <span>Results for "{searchQuery}"</span>
              <button
                onClick={() => {
                  setSearchQuery("");
                  setSearchResults([]);
                  setIsSearching(false);
                }}
                className="text-orange hover:underline"
              >
                Clear
              </button>
            </div>
          ) : null}

          <div className="mt-5 space-y-3">
            {loading ? (
              <div className="py-10 text-center">
                <Loader className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : null}
            {!loading && displayPosts.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {isSearching
                  ? "No results."
                  : tab === "mine"
                    ? "You haven't posted yet — switch to For you to share one."
                    : tab === "liked"
                      ? "Posts you like will show up here."
                      : "No posts yet. Be the first."}
              </p>
            ) : null}

            {displayPosts.map((post) => (
              <article
                key={post.id}
                id={`post-${post.id}`}
                className="scroll-mt-24 rounded-2xl border border-border bg-background p-5"
              >
                {post.reshareId ? (
                  <div className="mb-3 flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                    <Repeat2 className="h-3 w-3" /> Reshared
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange font-wordmark text-[10px] text-ink">
                      {(post.author[0] ?? "U").toUpperCase()}
                    </div>
                    <div>
                      <p className="text-sm font-semibold">{post.author}</p>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        {new Date(post.timestamp).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                        })}
                      </p>
                    </div>
                  </div>
                  <div className="relative">
                    <button
                      onClick={() => setMenuOpen(menuOpen === post.id ? null : post.id)}
                      className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
                      aria-label="Post menu"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    {menuOpen === post.id ? (
                      <div className="absolute right-0 top-9 z-20 w-40 rounded-2xl border border-border bg-card p-1 shadow-card">
                        {post.userId === userId ? (
                          <button
                            onClick={() => deletePost(post.id)}
                            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs text-destructive hover:bg-secondary"
                          >
                            <Trash2 className="h-3 w-3" /> Delete
                          </button>
                        ) : (
                          <>
                            <button
                              onClick={() => reportPost(post.id)}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs hover:bg-secondary"
                            >
                              <Flag className="h-3 w-3" /> Report
                            </button>
                            <button
                              onClick={() => blockUser(post.userId)}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs hover:bg-secondary"
                            >
                              <Ban className="h-3 w-3" /> Block user
                            </button>
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>

                {post.card ? <ShareCardView card={post.card} className="mt-4" /> : null}

                {post.text ? (
                  <p className="mt-4 whitespace-pre-wrap text-[15px] leading-relaxed">
                    {post.text}
                  </p>
                ) : null}

                {post.media.length > 0 ? (
                  <div className="mt-4 space-y-2">
                    {post.media.map((item) => {
                      if (!item.url) return null;
                      if (item.kind === "image") {
                        return (
                          <img
                            key={item.key}
                            src={item.url}
                            alt=""
                            loading="lazy"
                            onError={refreshMedia}
                            className="max-h-96 w-full rounded-xl border border-border object-cover"
                          />
                        );
                      }
                      if (item.kind === "video") {
                        return (
                          <video
                            key={item.key}
                            src={item.url}
                            controls
                            playsInline
                            preload="metadata"
                            onError={refreshMedia}
                            className="max-h-96 w-full rounded-xl bg-black"
                          />
                        );
                      }
                      if (item.kind === "audio") {
                        return (
                          <audio
                            key={item.key}
                            src={item.url}
                            controls
                            preload="metadata"
                            onError={refreshMedia}
                            className="w-full"
                          />
                        );
                      }
                      return null;
                    })}
                  </div>
                ) : null}

                <div className="mt-5 flex items-center gap-5 border-t border-border pt-4">
                  <button
                    onClick={() => toggleLike(post.id)}
                    className={cn(
                      "flex items-center gap-1.5 text-xs transition-colors",
                      post.likedByMe
                        ? "text-orange"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Heart className={cn("h-4 w-4", post.likedByMe && "fill-orange")} />
                    {post.likes}
                  </button>
                  <button
                    onClick={() => setReplyTo(replyTo === post.id ? null : post.id)}
                    className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {post.replyCount}
                  </button>
                  <button
                    onClick={() => reshare(post.id)}
                    disabled={resharing === post.id}
                    className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {resharing === post.id ? (
                      <Loader className="h-4 w-4 animate-spin" />
                    ) : (
                      <Repeat2 className="h-4 w-4" />
                    )}
                    {post.reshareCount}
                  </button>
                </div>

                {replyTo === post.id ? (
                  <div className="mt-3 flex gap-2">
                    <input
                      placeholder="Write a reply…"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      className="h-9 min-w-0 flex-1 rounded-full border border-border bg-card px-4 text-xs outline-none focus:border-orange"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") addReply(post.id);
                      }}
                    />
                    <button
                      onClick={() => addReply(post.id)}
                      disabled={!replyText.trim()}
                      className="rounded-full bg-foreground px-4 text-xs font-semibold text-background disabled:opacity-40"
                    >
                      Reply
                    </button>
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        </section>

        <aside className="hidden lg:block">
          <div className="sticky top-6 space-y-4">
            {topPost ? (
              <section className="rounded-2xl border border-border bg-card p-4" aria-label="Top post this week">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <Flame className="h-4 w-4 text-orange" /> Top post this week
                </p>
                <div className="mt-3 flex items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-ink">
                    {(topPost.author[0] ?? "U").toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold">{topPost.author}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {new Date(topPost.timestamp).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                      })}
                    </span>
                  </span>
                </div>
                <p className="mt-2 line-clamp-3 text-sm leading-relaxed">
                  {topPost.text || "Media post"}
                </p>
                <p className="mt-2 flex items-center gap-4 text-[11px] text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Heart className="h-3 w-3" /> {topPost.likes}
                  </span>
                  <span className="flex items-center gap-1">
                    <MessageCircle className="h-3 w-3" /> {topPost.replyCount}
                  </span>
                  <span className="flex items-center gap-1">
                    <Repeat2 className="h-3 w-3" /> {topPost.reshareCount}
                  </span>
                </p>
                <button
                  type="button"
                  onClick={() => scrollToPost(topPost.id)}
                  className="mt-3 w-full rounded-full bg-foreground py-1.5 text-xs font-semibold text-background transition-opacity hover:opacity-85"
                >
                  View post
                </button>
              </section>
            ) : null}

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="What's happening today">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <TrendingUp className="h-4 w-4 text-orange" /> What's happening today
              </p>
              {trending.length > 0 ? (
                <div className="mt-3 space-y-1">
                  {trending.map((post) => (
                    <button
                      key={post.id}
                      type="button"
                      onClick={() => scrollToPost(post.id)}
                      className="flex w-full items-start gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-secondary"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-ink">
                        {(post.author[0] ?? "U").toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-semibold">{post.author}</span>
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {post.text || "Media post"}
                        </span>
                        <span className="mt-1 flex items-center gap-3 text-[11px] text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Heart className="h-3 w-3" /> {post.likes}
                          </span>
                          <span className="flex items-center gap-1">
                            <MessageCircle className="h-3 w-3" /> {post.replyCount}
                          </span>
                          <span>
                            {new Date(post.timestamp).toLocaleDateString("en-IN", {
                              day: "numeric",
                              month: "short",
                            })}
                          </span>
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  Nothing trending in the last 24 hours yet.
                </p>
              )}
            </section>

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="Top contributors">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Users className="h-4 w-4 text-orange" /> Top contributors
              </p>
              {contributors.length > 0 ? (
                <div className="mt-3 space-y-1">
                  {contributors.map((contributor) => (
                    <div key={contributor.userId} className="flex items-center gap-2.5 px-2 py-2">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-ink">
                        {(contributor.author[0] ?? "U").toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-semibold">
                          {contributor.author}
                        </span>
                        <span className="block text-[11px] text-muted-foreground">
                          {contributor.posts} {contributor.posts === 1 ? "post" : "posts"} ·{" "}
                          {contributor.likes} likes
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">No activity yet.</p>
              )}
            </section>

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="Community stats">
              <p className="label-micro text-muted-foreground">Community</p>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                <div>
                  <p className="text-base font-semibold">{communityStats.posts}</p>
                  <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Recent posts</p>
                </div>
                <div>
                  <p className="text-base font-semibold">{communityStats.likes}</p>
                  <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Likes</p>
                </div>
                <div>
                  <p className="text-base font-semibold">{communityStats.replies}</p>
                  <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Replies</p>
                </div>
              </div>
            </section>

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="Exercise cue of the day">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Dumbbell className="h-4 w-4 text-orange" /> Exercise cue of the day
              </p>
              <Link
                to="/exercise/$name"
                params={{ name: exerciseCue.name }}
                className="-mx-2 mt-1 block rounded-xl px-2 py-2 transition-colors hover:bg-secondary"
              >
                <p className="truncate text-sm font-semibold">{exerciseCue.name}</p>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  <span className="font-medium text-foreground">Tip:</span> {exerciseCue.tips}
                </p>
                <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">Watch:</span> {exerciseCue.mistakes}
                </p>
              </Link>
            </section>
          </div>
        </aside>
        </div>
      </div>
    </MobileShell>
  );
}
