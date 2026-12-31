import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Ban,
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Dumbbell,
  Flag,
  Flame,
  Hash,
  Heart,
  Home,
  Loader,
  Menu,
  MessageCircle,
  MoreHorizontal,
  Paperclip,
  PenLine,
  Pin,
  Plus,
  Repeat2,
  Search,
  Send,
  Shield,
  Trash2,
  TrendingUp,
  User,
  UserCheck,
  UserPlus,
  Users,
  UtensilsCrossed,
  Vote,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { MobileShell } from "@/components/MobileShell";
import { PageHeader } from "@/components/editorial";
import { ShareCardView } from "@/components/ShareCard";
import { Avatar } from "@/components/Avatar";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/utils/cn";
import type {
  CommentSort,
  CommunityMedia,
  CommunityMeta,
  CommunityNotification,
  CommunityPost,
  CommunityReport,
  DmConversation,
  DmMessage,
  PollData,
  StreakLeaderboardRow,
  ShareCard,
  SortMode,
  SuggestedUser,
  TopWindow,
  UploadedMedia,
} from "@/utils/community";
import { useAuth } from "@/utils/oauth";
import { useProfile, calcTargets, GOAL_LABEL } from "@/utils/profile";
import { computeStreak, last7, mergeServerLogs } from "@/utils/habits";
import { fetchLogRange } from "@/services/sync";
import { EXERCISE_LIBRARY } from "@/utils/workouts";


const hoverProfileCache = new Map<string, any>();

/** X-style desktop hover card for authors (pointer:fine only). */
function HoverProfile({
  userId,
  name,
  isMe,
  onOpen,
  onToggleFollow,
  children,
}: {
  userId: string;
  name: string;
  isMe: boolean;
  onOpen: () => void;
  onToggleFollow: (id: string) => void;
  children: React.ReactNode;
}) {
  const [show, setShow] = useState(false);
  const [data, setData] = useState<any>(() => hoverProfileCache.get(userId) ?? null);
  const timer = useRef<number | null>(null);

  const enter = () => {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    timer.current = window.setTimeout(() => {
      setShow(true);
      if (!hoverProfileCache.has(userId)) {
        void (async () => {
          try {
            const { community } = await import("@/utils/community");
            const d = await community.postsByUser(userId, 1, "posts", "new");
            hoverProfileCache.set(userId, d.author);
            setData(d.author);
          } catch {
            // card just stays with the name/avatar we already have
          }
        })();
      }
    }, 450);
  };
  const leave = () => {
    if (timer.current) window.clearTimeout(timer.current);
    setShow(false);
  };

  return (
    <div className="relative" onMouseEnter={enter} onMouseLeave={leave}>
      {children}
      {show ? (
        <div className="absolute left-0 top-full z-40 mt-2 w-72 rounded-3xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center gap-3">
            <Avatar url={data?.avatar_url ?? null} name={name} className="h-11 w-11" textClassName="text-sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{name}</p>
              <p className="text-[11px] text-muted-foreground">
                {data?.account_kind && data.account_kind !== "real" ? `${data.account_kind} account · ` : ""}
                {data ? `${data.follower_count ?? 0} followers · ${data.following_count ?? 0} following` : "Loading…"}
              </p>
            </div>
            {!isMe && data ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFollow(userId);
                  const flipped = { ...data, followed_by_me: !data.followed_by_me };
                  hoverProfileCache.set(userId, flipped);
                  setData(flipped);
                }}
                className={cn(
                  "shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold",
                  data.followed_by_me
                    ? "border border-border text-muted-foreground hover:text-foreground"
                    : "bg-foreground text-background hover:opacity-85",
                )}
              >
                {data.followed_by_me ? "Following" : "Follow"}
              </button>
            ) : null}
          </div>
          {data ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {data.post_count ?? 0} posts · {data.comment_count ?? 0} comments ·{" "}
              {formatKarma(data.karma ?? 0)} karma
            </p>
          ) : null}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShow(false);
              onOpen();
            }}
            className="mt-3 w-full rounded-full border border-border py-2 text-xs font-semibold hover:border-foreground/40"
          >
            View profile
          </button>
        </div>
      ) : null}
    </div>
  );
}

export const Route = createFileRoute("/community")({
  head: () => ({ meta: [{ title: "Community — FitMentor" }] }),
  component: CommunityPage,
});

type PollView = {
  question: string;
  options: string[];
  counts: number[];
  totalVotes: number;
  myChoice: number;
};

type CommunityPostView = {
  id: string;
  author: string;
  userId: string;
  text: string;
  media: CommunityMedia[];
  card?: ShareCard;
  poll: PollView | null;
  timestamp: number;
  likedByMe: boolean;
  likes: number;
  score: number;
  upCount: number;
  downCount: number;
  myVote: number;
  replyCount: number;
  reshareCount: number;
  reshareId: string | null;
  parentId: string | null;
  communityId: string | null;
  flair: string | null;
  rootId: string | null;
  authorKarma: number;
  avatarUrl: string | null;
  accountKind: string;
};

type ThreadNode = CommunityPostView & { children: ThreadNode[]; depth: number };

function formatKarma(value: number): string {
  const abs = Math.abs(value);
  if (abs < 1000) return String(value);
  const scaled = value / 1000;
  return `${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}k`;
}

function toPollView(poll?: PollData): PollView | null {
  if (!poll || !Array.isArray(poll.options)) return null;
  return {
    question: poll.question ?? "",
    options: poll.options,
    counts: poll.options.map((_, i) => poll.counts?.[i] ?? 0),
    totalVotes: poll.total_votes ?? (poll.counts?.reduce((a, b) => a + b, 0) ?? 0),
    myChoice: poll.my_choice ?? -1,
  };
}

type Tab = "feed" | "following" | "explore" | "mine" | "liked" | "leaderboard" | "messages";
type ExploreSection = "popular" | "media" | "topics" | "people" | "communities";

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
    poll: toPollView(p.body?.poll),
    likedByMe: (p.my_vote ?? (p.liked_by_me ? 1 : 0)) === 1,
    likes: p.score ?? p.like_count ?? 0,
    score: p.score ?? p.like_count ?? 0,
    upCount: p.up_count ?? p.like_count ?? 0,
    downCount: p.down_count ?? 0,
    myVote: p.my_vote ?? (p.liked_by_me ? 1 : 0),
    replyCount: p.reply_count ?? 0,
    reshareCount: p.reshare_count ?? 0,
    reshareId: p.reshare_id ?? null,
    parentId: p.parent_id ?? null,
    communityId: p.community_id ?? null,
    flair: p.flair ?? null,
    rootId: p.root_id ?? null,
    authorKarma: p.author_karma ?? 0,
    avatarUrl: p.author_avatar_url ?? null,
    accountKind: p.author_account_kind ?? "real",
  };
}

function toThreadNode(p: CommunityPost): ThreadNode {
  return {
    ...toCommunityView(p),
    children: (p.children ?? []).map(toThreadNode),
    depth: p.depth ?? 1,
  };
}

function applyVoteLocal(
  p: CommunityPostView,
  direction: number,
): CommunityPostView {
  const score = p.score + (direction - p.myVote);
  const upCount = p.upCount - (p.myVote === 1 ? 1 : 0) + (direction === 1 ? 1 : 0);
  const downCount = p.downCount - (p.myVote === -1 ? 1 : 0) + (direction === -1 ? 1 : 0);
  return {
    ...p,
    score,
    likes: score,
    upCount: Math.max(0, upCount),
    downCount: Math.max(0, downCount),
    myVote: direction,
    likedByMe: direction === 1,
  };
}

function mapThreadNodes(
  nodes: ThreadNode[],
  fn: (p: CommunityPostView) => CommunityPostView,
): ThreadNode[] {
  return nodes.map((node) => ({
    ...fn(node),
    children: mapThreadNodes(node.children, fn),
    depth: node.depth,
  }));
}

function CommunityPage() {
  const user = useAuth();
  const userId = user?.sub ?? "";
  const [posts, setPosts] = useState<CommunityPostView[]>([]);
  const [tab, setTab] = useState<Tab>("feed");
  const [followingPostsList, setFollowingPostsList] = useState<CommunityPostView[]>([]);
  const [trendingPostsList, setTrendingPostsList] = useState<CommunityPostView[]>([]);
  const [suggestedUsers, setSuggestedUsers] = useState<SuggestedUser[]>([]);
  const [communities, setCommunities] = useState<CommunityMeta[]>([]);
  const [exploreSection, setExploreSection] = useState<ExploreSection>("popular");
  const [composerCommunity, setComposerCommunity] = useState("");
  const [authorView, setAuthorView] = useState<{
    userId: string;
    name: string;
    followedByMe: boolean;
    followsMe: boolean;
    followerCount: number;
    followingCount: number;
    postCount: number;
    commentCount: number;
    postKarma: number;
    commentKarma: number;
    karma: number;
    memberSince: string;
    avatarUrl: string | null;
    accountKind: string;
  } | null>(null);
  const [authorPosts, setAuthorPosts] = useState<CommunityPostView[]>([]);
  const [authorComments, setAuthorComments] = useState<CommunityPostView[]>([]);
  const [authorUpvoted, setAuthorUpvoted] = useState<CommunityPostView[]>([]);
  const [profileTab, setProfileTab] = useState<
    "posts" | "comments" | "upvoted" | "following" | "followers"
  >("posts");
  const [followingView, setFollowingView] = useState<"posts" | "accounts">("posts");
  const [followingAccountsList, setFollowingAccountsList] = useState<SuggestedUser[]>([]);
  const [profileFollowingList, setProfileFollowingList] = useState<SuggestedUser[]>([]);
  const [profileFollowersList, setProfileFollowersList] = useState<SuggestedUser[]>([]);
  const [sort, setSort] = useState<SortMode>("best");
  const [topWindow, setTopWindow] = useState<TopWindow>("week");
  const [threadPost, setThreadPost] = useState<CommunityPostView | null>(null);
  const [threadComments, setThreadComments] = useState<ThreadNode[]>([]);
  const [commentSort, setCommentSort] = useState<CommentSort>("best");
  const [collapsedComments, setCollapsedComments] = useState<Set<string>>(new Set());
  const [rootReplyText, setRootReplyText] = useState("");
  const [searchTab, setSearchTab] = useState<"posts" | "people" | "communities">("posts");
  const [searchUsersList, setSearchUsersList] = useState<SuggestedUser[]>([]);
  const [searchCommunitiesList, setSearchCommunitiesList] = useState<CommunityMeta[]>([]);
  const [composerFlair, setComposerFlair] = useState("");
  const [pollMode, setPollMode] = useState(false);
  const [lbRows, setLbRows] = useState<StreakLeaderboardRow[]>([]);
  const [lbMyRank, setLbMyRank] = useState<number | null>(null);
  const [lbMyStreak, setLbMyStreak] = useState(0);
  const [lbLoading, setLbLoading] = useState(true);
  const [lbError, setLbError] = useState<string | null>(null);
  const loadLeaderboard = useCallback(async () => {
    setLbLoading(true);
    try {
      const { community } = await import("@/utils/community");
      const d = await community.streakLeaderboard();
      setLbRows(d.streakLeaderboard ?? []);
      setLbMyRank(d.my_rank);
      setLbMyStreak(d.my_streak);
      setLbError(null);
    } catch (e) {
      setLbError(e instanceof Error ? e.message : "Could not load the leaderboard");
    } finally {
      setLbLoading(false);
    }
  }, []);
  useEffect(() => {
    void loadLeaderboard();
    void loadDmConversations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadLeaderboard]);
  const [dmPartner, setDmPartner] = useState<{
    userId: string;
    name: string;
    avatarUrl: string | null;
  } | null>(null);
  const [dmConversations, setDmConversations] = useState<DmConversation[]>([]);
  const [dmMessages, setDmMessages] = useState<DmMessage[]>([]);
  const [dmLocked, setDmLocked] = useState(false);
  const [dmInput, setDmInput] = useState("");
  const [dmSending, setDmSending] = useState(false);
  const dmLastIncomingRef = useRef(0);
  const [dmError, setDmError] = useState<string | null>(null);
  const loadDmConversations = useCallback(async () => {
    try {
      const { community } = await import("@/utils/community");
      const d = await community.dmConversations();
      setDmConversations(d.dmConversations ?? []);
      setDmError(null);
    } catch (e) {
      setDmError(e instanceof Error ? e.message : "Could not load messages");
    }
  }, []);
  const loadDmThread = useCallback(
    async (partnerId: string) => {
      try {
        const { community } = await import("@/utils/community");
        const d = await community.dmThread(partnerId);
        const messages = d.messages ?? [];
        setDmMessages(messages);
        setDmLocked(!!d.locked);
        const latestIncoming = messages
          .filter((m) => m.sender_id !== userId)
          .reduce((mx, m) => Math.max(mx, m.ts_ms), 0);
        if (latestIncoming > dmLastIncomingRef.current) {
          dmLastIncomingRef.current = latestIncoming;
          void community
            .dmRead(partnerId)
            .then(() => void loadDmConversations())
            .catch(() => undefined);
        }
      } catch {
        // keep previous thread on transient errors
      }
    },
    [userId, loadDmConversations],
  );
  useEffect(() => {
    if (tab !== "messages" || dmPartner) return;
    void loadDmConversations();
    const t = setInterval(() => void loadDmConversations(), 30_000);
    return () => clearInterval(t);
  }, [tab, dmPartner, loadDmConversations]);
  useEffect(() => {
    if (!dmPartner) return;
    dmLastIncomingRef.current = 0;
    void loadDmThread(dmPartner.userId);
    const t = setInterval(() => void loadDmThread(dmPartner.userId), 5_000);
    return () => clearInterval(t);
  }, [dmPartner, loadDmThread]);
  const openDm = (partner: { userId: string; name: string; avatarUrl: string | null }) => {
    setMessagesOpen(false);
    setDmPartner(partner);
    setDmInput("");
  };
  const sendDm = async () => {
    const text = dmInput.trim();
    if (!text || !dmPartner || dmSending || dmLocked) return;
    setDmSending(true);
    try {
      const { community } = await import("@/utils/community");
      const d = await community.dmSend(dmPartner.userId, text);
      setDmMessages((prev) => [...prev, d.message]);
      setDmInput("");
      void loadDmConversations();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send message");
    } finally {
      setDmSending(false);
    }
  };
  const dmTotalUnread = dmConversations.reduce((n, c) => n + (c.unread ?? 0), 0);
  const [lbDialogOpen, setLbDialogOpen] = useState(false);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [pollOptions, setPollOptions] = useState<string[]>(["", ""]);
  const [modSettingsOpen, setModSettingsOpen] = useState(false);
  const [rulesDraft, setRulesDraft] = useState("");
  const [flairsDraft, setFlairsDraft] = useState("");
  const [modQueueOpen, setModQueueOpen] = useState(false);
  const [modReports, setModReports] = useState<CommunityReport[]>([]);
  const [communityView, setCommunityView] = useState<CommunityMeta | null>(null);
  const [communityPosts, setCommunityPosts] = useState<CommunityPostView[]>([]);
  const [newCommunityName, setNewCommunityName] = useState("");
  const [newCommunityDesc, setNewCommunityDesc] = useState("");
  const [creatingCommunity, setCreatingCommunity] = useState(false);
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
  const [progressOpen, setProgressOpen] = useState(false);
  const [weekOpen, setWeekOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [cueOpen, setCueOpen] = useState(false);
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
      const data = await community.feed(30, sort, topWindow);
      setPosts(data.feed.map(toCommunityView));
    } catch {
      // Silently keep the previous feed on transient errors.
    } finally {
      setLoading(false);
    }
  }, [sort, topWindow]);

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
      const data = await community.myUpvotedPosts(30);
      setLikedPostsList(data.myUpvotedPosts.map(toCommunityView));
    } catch {
      // keep previous list on transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  const loadFollowing = useCallback(
    async (sortOverride?: SortMode, windowOverride?: TopWindow) => {
      try {
        setLoading(true);
        const { community } = await import("@/utils/community");
        const data = await community.followingFeed(
          30,
          sortOverride ?? sort,
          windowOverride ?? topWindow,
        );
      setFollowingPostsList(data.followingFeed.map(toCommunityView));
    } catch {
      // keep previous list on transient errors
    } finally {
      setLoading(false);
    }
  }, [sort, topWindow]);

  const loadFollowingAccounts = useCallback(async (targetId: string) => {
    try {
      const { community } = await import("@/utils/community");
      const data = await community.followingUsers(targetId, 50);
      setFollowingAccountsList(data.followingUsers);
    } catch {
      // keep previous accounts list on transient errors
    }
  }, []);

  const loadSuggested = useCallback(async () => {
    try {
      const { community } = await import("@/utils/community");
      const data = await community.suggestedUsers(10);
      setSuggestedUsers(data.suggestedUsers);
    } catch {
      // keep previous suggestions on transient errors
    }
  }, []);

  const loadCommunities = useCallback(async () => {
    try {
      const { community } = await import("@/utils/community");
      const data = await community.listCommunities();
      setCommunities(data.communities);
    } catch {
      // rails keep previous data on transient errors
    }
  }, []);

  const loadExplore = useCallback(async () => {
    try {
      setLoading(true);
      const { community } = await import("@/utils/community");
      const [trend, people] = await Promise.all([
        community.trendingPosts(20),
        community.suggestedUsers(10),
      ]);
      setTrendingPostsList(trend.trendingPosts.map(toCommunityView));
      setSuggestedUsers(people.suggestedUsers);
    } catch {
      // keep previous explore data on transient errors
    } finally {
      setLoading(false);
    }
    void loadCommunities();
  }, [loadCommunities]);

  useEffect(() => {
    void loadCommunities();
  }, [loadCommunities]);

  const openAuthor = async (
    targetUserId: string,
    fallbackName?: string,
    kind: "posts" | "comments" | "upvoted" | "following" | "followers" = "posts",
  ) => {
    if (!targetUserId) return;
    try {
      setLoading(true);
      const { community } = await import("@/utils/community");
      const data = await community.postsByUser(targetUserId, 30, kind, "new");
      setAuthorView({
        userId: targetUserId,
        name: data.author.name || fallbackName || "User",
        followedByMe: !!data.author.followed_by_me,
        followsMe: !!data.author.follows_me,
        followerCount: data.author.follower_count,
        followingCount: data.author.following_count,
        postCount: data.author.post_count,
        commentCount: data.author.comment_count ?? 0,
        postKarma: data.author.post_karma ?? 0,
        commentKarma: data.author.comment_karma ?? 0,
        karma: data.author.karma ?? 0,
        memberSince: data.author.member_since ?? "",
        avatarUrl: data.author.avatar_url ?? null,
        accountKind: data.author.account_kind ?? "real",
      });
      const mapped = data.postsByUser.map(toCommunityView);
      if (kind === "comments") setAuthorComments(mapped);
      else if (kind === "upvoted") setAuthorUpvoted(mapped);
      else setAuthorPosts(mapped);
      if (kind === "following") {
        const list = await community.followingUsers(targetUserId, 50);
        setProfileFollowingList(list.followingUsers);
      } else if (kind === "followers") {
        const list = await community.followersUsers(targetUserId, 50);
        setProfileFollowersList(list.followersUsers);
      }
      setProfileTab(kind);
      setCommunityView(null);
      setCommunityPosts([]);
      setThreadPost(null);
      setThreadComments([]);
      setIsSearching(false);
      setSearchResults([]);
    } catch {
      toast.error("Could not load this member");
    } finally {
      setLoading(false);
    }
  };

  const loadProfileList = async (kind: "following" | "followers") => {
    if (!authorView) return;
    try {
      setLoading(true);
      const { community } = await import("@/utils/community");
      if (kind === "following") {
        const data = await community.followingUsers(authorView.userId, 50);
        setProfileFollowingList(data.followingUsers);
      } else {
        const data = await community.followersUsers(authorView.userId, 50);
        setProfileFollowersList(data.followersUsers);
      }
      setProfileTab(kind);
    } catch {
      toast.error("Could not load this list");
    } finally {
      setLoading(false);
    }
  };

  const openCommunity = async (slug: string) => {
    if (!slug) return;
    try {
      setLoading(true);
      const { community } = await import("@/utils/community");
      const data = await community.getCommunity(slug, 30, sort, topWindow);
      setCommunityView(data.community);
      setCommunityPosts(data.posts.map(toCommunityView));
      setComposerCommunity(data.community.id);
      setComposerFlair("");
      setModSettingsOpen(false);
      setModQueueOpen(false);
      setAuthorView(null);
      setAuthorPosts([]);
      setThreadPost(null);
      setThreadComments([]);
      setIsSearching(false);
      setSearchResults([]);
    } catch {
      toast.error("Could not load this community");
    } finally {
      setLoading(false);
    }
  };

  const closeOverlays = () => {
    setAuthorView(null);
    setAuthorPosts([]);
    setAuthorComments([]);
    setAuthorUpvoted([]);
    setProfileFollowingList([]);
    setProfileFollowersList([]);
    setProfileTab("posts");
    setCommunityView(null);
    setCommunityPosts([]);
    setComposerCommunity("");
    setComposerFlair("");
    setThreadPost(null);
    setThreadComments([]);
    setModSettingsOpen(false);
    setModQueueOpen(false);
  };

  const openThread = async (postId: string) => {
    if (!postId) return;
    try {
      setLoading(true);
      const { community } = await import("@/utils/community");
      const data = await community.thread(postId, commentSort);
      setThreadPost(toCommunityView(data.post));
      setThreadComments(data.comments.map(toThreadNode));
      setCollapsedComments(new Set());
      setReplyTo(null);
      setReplyText("");
      setRootReplyText("");
    } catch {
      toast.error("Could not open this thread");
    } finally {
      setLoading(false);
    }
  };

  const closeThread = () => {
    setThreadPost(null);
    setThreadComments([]);
    setCollapsedComments(new Set());
  };

  useEffect(() => {
    if (threadPost) void openThread(threadPost.rootId || threadPost.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commentSort]);

  useEffect(() => {
    if (threadPost || isSearching) return;
    if (communityView) void openCommunity(communityView.id);
    else if (authorView && profileTab !== "following" && profileTab !== "followers")
      void openAuthor(authorView.userId, authorView.name, profileTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort, topWindow]);

  const applyFollowResult = (targetUserId: string, following: boolean, followerCount?: number) => {
    setSuggestedUsers((prev) =>
      following
        ? prev.filter((u) => u.user_id !== targetUserId)
        : prev.map((u) =>
            u.user_id === targetUserId
              ? {
                  ...u,
                  followed_by_me: false,
                  follower_count: followerCount ?? Math.max(0, u.follower_count - 1),
                }
              : u,
          ),
    );
    setAuthorView((prev) =>
      prev && prev.userId === targetUserId
        ? {
            ...prev,
            followedByMe: following,
            followerCount: followerCount ?? prev.followerCount + (following ? 1 : -1),
          }
        : prev,
    );
    if (!following) {
      setFollowingAccountsList((prev) => prev.filter((u) => u.user_id !== targetUserId));
      setProfileFollowingList((prev) => prev.filter((u) => u.user_id !== targetUserId));
    }
  };

  const toggleFollowUser = async (targetUserId: string) => {
    try {
      const { community } = await import("@/utils/community");
      const result = await community.toggleFollow(targetUserId);
      applyFollowResult(targetUserId, result.toggleFollow.following, result.toggleFollow.follower_count);
      toast.success(result.toggleFollow.following ? "Following" : "Unfollowed");
      void loadSuggested();
      if (tab === "following") {
        void loadFollowing();
        void loadFollowingAccounts(userId);
      }
      if (authorView) {
        if (profileTab === "following") void loadProfileList("following");
        if (profileTab === "followers") void loadProfileList("followers");
      }
    } catch {
      toast.error("Could not update follow");
    }
  };

  const toggleJoinCommunity = async (slug: string) => {
    try {
      const { community } = await import("@/utils/community");
      const result = await community.toggleCommunityMembership(slug);
      const { joined, member_count: memberCount } = result.toggleCommunityMembership;
      setCommunities((prev) =>
        prev.map((c) =>
          c.id === slug ? { ...c, joined_by_me: joined, member_count: memberCount } : c,
        ),
      );
      setCommunityView((prev) =>
        prev && prev.id === slug
          ? { ...prev, joined_by_me: joined, member_count: memberCount }
          : prev,
      );
      toast.success(joined ? "Joined community" : "Left community");
    } catch {
      toast.error("Could not update membership");
    }
  };

  const submitCreateCommunity = async () => {
    const name = newCommunityName.trim();
    if (name.length < 2) {
      toast.error("Give your community a name");
      return;
    }
    setCreatingCommunity(true);
    try {
      const { community } = await import("@/utils/community");
      const result = await community.createCommunity(name, newCommunityDesc.trim());
      const created = result.createCommunity;
      setCommunities((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      setNewCommunityName("");
      setNewCommunityDesc("");
      toast.success("Community created");
      await openCommunity(created.id);
    } catch {
      toast.error("Could not create community");
    } finally {
      setCreatingCommunity(false);
    }
  };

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

  const selectTab = (next: Tab) => {
    setTab(next);
    closeOverlays();
    setIsSearching(false);
    setSearchQuery("");
    setSearchResults([]);
    if (next === "mine") void loadMine();
    if (next === "liked") void loadLiked();
    if (next === "following") {
      // No sort pills on Following: always Best, no hidden sort carry-over.
      setSort("best");
      setTopWindow("week");
      setFollowingView("posts");
      void loadFollowing("best", "week");
      void loadFollowingAccounts(userId);
    }
    if (next === "explore") {
      setSort("best");
      setTopWindow("week");
      void loadExplore();
    }
    if (next === "leaderboard") void loadLeaderboard();
    if (next === "messages") void loadDmConversations();
    if (next === "leaderboard" || next === "messages") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (next === "feed") void loadFeed();
  };

  const mapEverywhere = (fn: (p: CommunityPostView) => CommunityPostView) => {
    setPosts((prev) => prev.map(fn));
    setMyPostsList((prev) => prev.map(fn));
    setLikedPostsList((prev) => prev.map(fn));
    setFollowingPostsList((prev) => prev.map(fn));
    setTrendingPostsList((prev) => prev.map(fn));
    setAuthorPosts((prev) => prev.map(fn));
    setAuthorComments((prev) => prev.map(fn));
    setAuthorUpvoted((prev) => prev.map(fn));
    setCommunityPosts((prev) => prev.map(fn));
    setSearchResults((prev) => prev.map(fn));
    setThreadPost((prev) => (prev ? fn(prev) : prev));
    setThreadComments((prev) => mapThreadNodes(prev, fn));
  };

  const findPostAnywhere = (postId: string): CommunityPostView | undefined => {
    const pools: CommunityPostView[][] = [
      posts,
      myPostsList,
      likedPostsList,
      followingPostsList,
      trendingPostsList,
      authorPosts,
      authorComments,
      authorUpvoted,
      communityPosts,
      searchResults,
    ];
    for (const pool of pools) {
      const hit = pool.find((p) => p.id === postId);
      if (hit) return hit;
    }
    if (threadPost?.id === postId) return threadPost;
    const walk = (nodes: ThreadNode[]): ThreadNode | undefined => {
      for (const node of nodes) {
        if (node.id === postId) return node;
        const hit = walk(node.children);
        if (hit) return hit;
      }
      return undefined;
    };
    return walk(threadComments);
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
    const targetCommunity = composerCommunity || communityView?.id || "";
    if (pollMode) {
      const question = newPost.trim();
      const options = pollOptions.map((option) => option.trim()).filter(Boolean);
      if (!question || options.length < 2) {
        toast.error("Add a question and at least two options");
        return;
      }
      setPosting(true);
      try {
        const { community } = await import("@/utils/community");
        const result = await community.createPost(
          question,
          [],
          undefined,
          targetCommunity || undefined,
          composerFlair || undefined,
          { question, options },
        );
        const created = toCommunityView(result.createPost);
        setPosts((prev) => [created, ...prev]);
        setMyPostsList((prev) => [created, ...prev]);
        if (targetCommunity) {
          setCommunityPosts((prev) => [created, ...prev]);
          void loadCommunities();
        }
        setMyStats((prev) => (prev ? { ...prev, posts: prev.posts + 1 } : prev));
        setNewPost("");
        setAttachments([]);
        setPollMode(false);
        setPollOptions(["", ""]);
        setComposerFlair("");
        toast.success("Poll posted");
      } catch {
        toast.error("Failed to post poll");
      }
      setPosting(false);
      return;
    }
    if (!newPost.trim() && attachments.length === 0) return;
    setPosting(true);
    try {
      const { community } = await import("@/utils/community");
      const result = await community.createPost(
        newPost.trim(),
        attachments,
        undefined,
        targetCommunity || undefined,
        composerFlair || undefined,
      );
      const created = toCommunityView(result.createPost);
      setPosts((prev) => [created, ...prev]);
      setMyPostsList((prev) => [created, ...prev]);
      if (targetCommunity) {
        setCommunityPosts((prev) => [created, ...prev]);
        void loadCommunities();
      }
      setMyStats((prev) => (prev ? { ...prev, posts: prev.posts + 1 } : prev));
      setNewPost("");
      setAttachments([]);
      setComposerFlair("");
      toast.success("Posted");
    } catch {
      toast.error("Failed to post");
    }
    setPosting(false);
  };

  const vote = async (postId: string, direction: number) => {
    const current = findPostAnywhere(postId);
    if (current) {
      mapEverywhere((p) => (p.id === postId ? applyVoteLocal(p, direction) : p));
    }
    try {
      const { community } = await import("@/utils/community");
      const result = await community.setVote(postId, direction);
      const { my_vote: myVote, score, up_count: upCount, down_count: downCount } =
        result.setVote;
      mapEverywhere((p) =>
        p.id === postId
          ? { ...p, myVote, score, likes: score, upCount, downCount, likedByMe: myVote === 1 }
          : p,
      );
      if (tab === "liked" && myVote !== 1) {
        setLikedPostsList((prev) => prev.filter((p) => p.id !== postId));
      }
      if (authorView && profileTab === "upvoted" && myVote !== 1) {
        setAuthorUpvoted((prev) => prev.filter((p) => p.id !== postId));
      }
    } catch {
      if (current) {
        mapEverywhere((p) => (p.id === postId ? current : p));
      }
      toast.error("Could not save your vote");
    }
  };

  const votePollNow = async (postId: string, optionIndex: number) => {
    try {
      const { community } = await import("@/utils/community");
      const result = await community.votePoll(postId, optionIndex);
      mapEverywhere((p) =>
        p.id === postId && p.poll
          ? {
              ...p,
              poll: {
                ...p.poll,
                counts: result.votePoll.counts,
                totalVotes: result.votePoll.total_votes,
                myChoice: result.votePoll.my_choice,
              },
            }
          : p,
      );
    } catch {
      toast.error("Could not save your poll vote");
    }
  };

  const addReply = async (postId: string, text: string) => {
    const clean = text.trim();
    if (!clean) return;
    try {
      const { community } = await import("@/utils/community");
      await community.replyToPost(postId, clean, []);
      mapEverywhere((p) => (p.id === postId ? { ...p, replyCount: p.replyCount + 1 } : p));
      setReplyText("");
      setReplyTo(null);
      setRootReplyText("");
      toast.success("Replied");
      if (threadPost) void openThread(threadPost.rootId || threadPost.id);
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
      if (communityView && reshared.communityId === communityView.id) {
        setCommunityPosts((prev) => [reshared, ...prev]);
      }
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
      setSearchUsersList([]);
      setSearchCommunitiesList([]);
      setIsSearching(false);
      return;
    }
    setSearchQuery(q);
    setSearchTab("posts");
    setIsSearching(true);
    setThreadPost(null);
    setThreadComments([]);
    try {
      const { community } = await import("@/utils/community");
      const [postsData, usersData, communitiesData] = await Promise.all([
        community.search(q, 30),
        community.searchUsers(q, 20).catch(() => ({ searchUsers: [] })),
        community.searchCommunities(q, 20).catch(() => ({ searchCommunities: [] })),
      ]);
      setSearchResults(postsData.search.map(toCommunityView));
      setSearchUsersList(usersData.searchUsers);
      setSearchCommunitiesList(communitiesData.searchCommunities);
    } catch {
      setSearchResults([]);
      setSearchUsersList([]);
      setSearchCommunitiesList([]);
    }
  };

  const removePostFromLists = (postId: string) => {
    setPosts((prev) => prev.filter((p) => p.id !== postId));
    setMyPostsList((prev) => prev.filter((p) => p.id !== postId));
    setLikedPostsList((prev) => prev.filter((p) => p.id !== postId));
    setFollowingPostsList((prev) => prev.filter((p) => p.id !== postId));
    setTrendingPostsList((prev) => prev.filter((p) => p.id !== postId));
    setAuthorPosts((prev) => prev.filter((p) => p.id !== postId));
    setAuthorComments((prev) => prev.filter((p) => p.id !== postId));
    setAuthorUpvoted((prev) => prev.filter((p) => p.id !== postId));
    setCommunityPosts((prev) => prev.filter((p) => p.id !== postId));
    setSearchResults((prev) => prev.filter((p) => p.id !== postId));
    if (threadPost?.id === postId) closeThread();
  };

  const isModFor = (slug: string | null) => {
    if (!slug) return false;
    if (communityView?.id === slug && communityView?.is_mod_by_me) return true;
    return !!communities.find((c) => c.id === slug)?.is_mod_by_me;
  };

  const applyCommunityMeta = (meta: CommunityMeta) => {
    setCommunities((prev) => prev.map((c) => (c.id === meta.id ? { ...c, ...meta } : c)));
    setCommunityView((prev) => (prev && prev.id === meta.id ? { ...prev, ...meta } : prev));
    setSearchCommunitiesList((prev) =>
      prev.map((c) => (c.id === meta.id ? { ...c, ...meta } : c)),
    );
  };

  const saveCommunitySettings = async () => {
    if (!communityView) return;
    try {
      const { community } = await import("@/utils/community");
      const result = await community.updateCommunitySettings(communityView.id, {
        rules: rulesDraft.split("\n").map((line) => line.trim()).filter(Boolean),
        flairs: flairsDraft.split(",").map((f) => f.trim()).filter(Boolean),
      });
      applyCommunityMeta(result.updateCommunitySettings);
      setModSettingsOpen(false);
      toast.success("Community updated");
    } catch {
      toast.error("Could not update community");
    }
  };

  const toggleSticky = async (post: CommunityPostView) => {
    const slug = post.communityId;
    if (!slug) return;
    const current = communities.find((c) => c.id === slug)?.sticky_post_id ?? communityView?.sticky_post_id;
    try {
      const { community } = await import("@/utils/community");
      const result = await community.setStickyPost(slug, current === post.id ? "" : post.id);
      applyCommunityMeta(result.setStickyPost);
      toast.success(current === post.id ? "Unpinned" : "Pinned to community");
    } catch {
      toast.error("Could not update pinned post");
    }
    setMenuOpen(null);
  };

  const modRemove = async (postId: string) => {
    try {
      const { community } = await import("@/utils/community");
      await community.modRemovePost(postId);
      removePostFromLists(postId);
      toast.success("Post removed");
      if (modQueueOpen) void loadModQueue();
    } catch {
      toast.error("Could not remove post");
    }
    setMenuOpen(null);
  };

  const loadModQueue = async () => {
    if (!communityView) return;
    try {
      const { community } = await import("@/utils/community");
      const data = await community.modReportQueue(communityView.id, 20);
      setModReports(data.modReportQueue);
    } catch {
      setModReports([]);
    }
  };

  const dismissReport = async (report: CommunityReport) => {
    try {
      const { community } = await import("@/utils/community");
      await community.dismissReport(report.post_id, report.id);
      setModReports((prev) => prev.filter((r) => r.id !== report.id));
    } catch {
      toast.error("Could not dismiss report");
    }
  };

  const deletePost = async (postId: string) => {
    try {
      const { community } = await import("@/utils/community");
      await community.deletePost(postId);
      removePostFromLists(postId);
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
      setFollowingPostsList((prev) => prev.filter((p) => p.userId !== blockedId));
      setTrendingPostsList((prev) => prev.filter((p) => p.userId !== blockedId));
      setAuthorPosts((prev) => prev.filter((p) => p.userId !== blockedId));
      setAuthorComments((prev) => prev.filter((p) => p.userId !== blockedId));
      setAuthorUpvoted((prev) => prev.filter((p) => p.userId !== blockedId));
      setCommunityPosts((prev) => prev.filter((p) => p.userId !== blockedId));
      setSearchResults((prev) => prev.filter((p) => p.userId !== blockedId));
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

  const exploreMediaPosts = [...posts, ...trendingPostsList].filter(
    (p, i, arr) => p.media.length > 0 && arr.findIndex((x) => x.id === p.id) === i,
  );
  const explorePanelActive =
    tab === "explore" &&
    !authorView &&
    !communityView &&
    (exploreSection === "topics" || exploreSection === "people" || exploreSection === "communities");
  const followingAccountsActive =
    tab === "following" &&
    followingView === "accounts" &&
    !isSearching &&
    !authorView &&
    !communityView &&
    !threadPost;
  const profileListActive =
    !!authorView && (profileTab === "following" || profileTab === "followers");
  const panelActive = explorePanelActive || followingAccountsActive || profileListActive;
  const pinnedCommunityPosts = communityView?.sticky_post_id
    ? [
        ...communityPosts.filter((p) => p.id === communityView.sticky_post_id),
        ...communityPosts.filter((p) => p.id !== communityView.sticky_post_id),
      ]
    : communityPosts;
  const displayPosts = isSearching
    ? searchTab === "posts"
      ? searchResults
      : []
    : threadPost
      ? []
      : authorView
        ? profileTab === "comments"
          ? authorComments
          : profileTab === "upvoted"
            ? authorUpvoted
            : profileTab === "following" || profileTab === "followers"
              ? []
              : authorPosts
        : communityView
          ? pinnedCommunityPosts
          : tab === "mine"
          ? myPostsList
          : tab === "liked"
            ? likedPostsList
            : tab === "following"
              ? followingPostsList
              : tab === "explore"
                ? exploreSection === "media"
                  ? exploreMediaPosts
                  : trendingPostsList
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
  const scrollToPost = (id: string) => {
    document.getElementById(`post-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const scoreOf = (p: CommunityPostView) => p.likes * 2 + p.replyCount * 3 + p.reshareCount * 5;
  const topPost =
    posts
      .filter((p) => !p.parentId && p.timestamp >= nowMs - 7 * 86_400_000)
      .sort((a, b) => scoreOf(b) - scoreOf(a))[0] ?? null;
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
  const joinedCommunities = communities.filter((c) => c.joined_by_me);
  const topCommunities = [...communities]
    .sort(
      (a, b) =>
        b.member_count + b.week_post_count * 2 - (a.member_count + a.week_post_count * 2),
    )
    .slice(0, 5);
  const exploreTopics = (() => {
    const counts = new Map<string, number>();
    for (const p of [...posts, ...trendingPostsList]) {
      if (p.parentId) continue;
      for (const match of p.text.matchAll(/#[\p{L}\p{N}_]+/gu)) {
        const tag = match[0].toLowerCase();
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  })();
  const communityNameFor = (slug: string | null) =>
    slug ? (communities.find((c) => c.id === slug)?.name ?? slug.replace(/-/g, " ")) : null;
  const composerCommunityMeta =
    communities.find((c) => c.id === (composerCommunity || communityView?.id || "")) ??
    communityView ??
    null;
  const focusComposer = () => {
    if (authorView || (tab !== "feed" && !communityView)) selectTab("feed");
    setTimeout(() => {
      composerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      composerRef.current?.focus();
    }, 60);
  };
  const focusSearch = () => {
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-community-search]"),
    );
    const visible = inputs.find((input) => input.offsetParent !== null) ?? searchInputRef.current;
    visible?.scrollIntoView({ behavior: "smooth", block: "center" });
    visible?.focus();
  };
  const navClass = (active: boolean) =>
    `flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
      active
        ? "bg-secondary text-foreground"
        : "text-muted-foreground hover:bg-secondary hover:text-foreground"
    }`;

  const renderAccountRow = (person: SuggestedUser) => (
    <div
      key={person.user_id}
      onClick={() => void openAuthor(person.user_id, person.name)}
      className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2 transition-colors hover:bg-secondary"
    >
      <button
        type="button"
        onClick={() => void openAuthor(person.user_id, person.name)}
        aria-label={`Open ${person.name}'s account page`}
        className="shrink-0 rounded-lg transition-opacity hover:opacity-90"
      >
        <Avatar url={person.avatar_url} name={person.name} className="h-9 w-9" textClassName="text-[10px]" />
      </button>
      <span className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => void openAuthor(person.user_id, person.name)}
          className="block max-w-full truncate text-left text-sm font-semibold hover:underline"
        >
          {person.name}
          {person.account_kind && person.account_kind !== "real" ? (
            <span className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {person.account_kind}
            </span>
          ) : null}
        </button>
        <span className="block truncate text-[11px] text-muted-foreground">
          {person.post_count} {person.post_count === 1 ? "post" : "posts"} · {person.follower_count}{" "}
          {person.follower_count === 1 ? "follower" : "followers"}
          {(person.karma ?? 0) !== 0 ? ` · ${formatKarma(person.karma ?? 0)} karma` : ""}
        </span>
      </span>
      {person.user_id === userId ? (
        <span className="shrink-0 rounded-full border border-border px-3 py-1.5 text-[11px] font-semibold text-muted-foreground">
          You
        </span>
      ) : person.followed_by_me ? (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); void toggleFollowUser(person.user_id); }}
          className="flex shrink-0 items-center gap-1 rounded-full border border-border px-3 py-1.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
        >
          <UserCheck className="h-3 w-3" /> Following
        </button>
      ) : (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); void toggleFollowUser(person.user_id); }}
          className="flex shrink-0 items-center gap-1 rounded-full bg-foreground px-3 py-1.5 text-[11px] font-semibold text-background transition-opacity hover:opacity-85"
        >
          <UserPlus className="h-3 w-3" /> Follow
        </button>
      )}
    </div>
  );

  const renderMedia = (post: CommunityPostView) =>
    post.media.length > 0 ? (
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
    ) : null;

  const renderPoll = (post: CommunityPostView) => {
    if (!post.poll) return null;
    const poll = post.poll;
    const voted = poll.myChoice >= 0;
    return (
      <div className="mt-4 rounded-2xl border border-border bg-secondary/40 p-3 shadow-sm">
        {poll.question && poll.question !== post.text ? (
          <p className="text-sm font-semibold">{poll.question}</p>
        ) : null}
        <div className={poll.question && poll.question !== post.text ? "mt-2 space-y-1.5" : "space-y-1.5"}>
          {poll.options.map((option, index) => {
            const count = poll.counts[index] ?? 0;
            const pct = poll.totalVotes > 0 ? Math.round((count / poll.totalVotes) * 100) : 0;
            const mine = poll.myChoice === index;
            return (
              <button
                key={index}
                type="button"
                onClick={() => void votePollNow(post.id, index)}
                className={cn(
                  "relative w-full overflow-hidden rounded-xl border px-3 py-2 text-left text-sm transition-colors",
                  mine
                    ? "border-orange font-semibold"
                    : "border-border hover:border-foreground/30",
                )}
              >
                {voted ? (
                  <span
                    className={cn(
                      "absolute inset-y-0 left-0",
                      mine ? "bg-orange/20" : "bg-secondary",
                    )}
                    style={{ width: `${pct}%` }}
                  />
                ) : null}
                <span className="relative flex items-center justify-between gap-2">
                  <span>{option}</span>
                  {voted ? (
                    <span className="text-xs text-muted-foreground">
                      {pct}% · {count}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">
          {poll.totalVotes} {poll.totalVotes === 1 ? "vote" : "votes"}
          {voted ? " · your vote counted" : ""}
        </p>
      </div>
    );
  };

  const renderVoteBar = (post: CommunityPostView) => (
    <div className="flex items-center gap-0.5 rounded-full border border-border px-1 py-0.5">
      <button
        type="button"
        aria-label="Upvote"
        aria-pressed={post.myVote === 1}
        onClick={() => void vote(post.id, post.myVote === 1 ? 0 : 1)}
        className={cn(
          "flex h-11 w-11 items-center justify-center rounded-full transition-colors sm:h-6 sm:w-6",
          post.myVote === 1
            ? "text-orange"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <ChevronUp className="h-4 w-4" />
      </button>
      <span
        className={cn(
          "min-w-7 text-center text-xs font-bold",
          post.myVote === 1 && "text-orange",
          post.myVote === -1 && "text-sky-400",
        )}
      >
        {formatKarma(post.score)}
      </span>
      <button
        type="button"
        aria-label="Downvote"
        aria-pressed={post.myVote === -1}
        onClick={() => void vote(post.id, post.myVote === -1 ? 0 : -1)}
        className={cn(
          "flex h-11 w-11 items-center justify-center rounded-full transition-colors sm:h-6 sm:w-6",
          post.myVote === -1
            ? "text-sky-400"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <ChevronDown className="h-4 w-4" />
      </button>
    </div>
  );

  const toggleCollapse = (id: string) => {
    setCollapsedComments((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderCommentNode = (node: ThreadNode): React.ReactNode => {
    const collapsed = collapsedComments.has(node.id);
    return (
      <div key={node.id} className={node.depth > 1 ? "ml-1.5 border-l border-border pl-2 sm:ml-4 sm:pl-3" : ""}>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void openAuthor(node.userId, node.author)}
            aria-label={`Open ${node.author}'s account page`}
            className="shrink-0 rounded-lg transition-opacity hover:opacity-90"
          >
            <Avatar url={node.avatarUrl} name={node.author} className="h-7 w-7" textClassName="text-[9px]" />
          </button>
          <button
            type="button"
            onClick={() => void openAuthor(node.userId, node.author)}
            className="truncate text-xs font-semibold hover:underline"
          >
            {node.author}
          </button>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {new Date(node.timestamp).toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
            })}
            {node.authorKarma !== 0 ? ` · ${formatKarma(node.authorKarma)} karma` : ""}
          </span>
          {node.children.length > 0 ? (
            <button
              type="button"
              onClick={() => toggleCollapse(node.id)}
              aria-label={collapsed ? "Expand replies" : "Collapse replies"}
              className="ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-transform hover:bg-secondary"
            >
              <ChevronDown
                className={cn("h-3.5 w-3.5 transition-transform", collapsed && "-rotate-90")}
              />
            </button>
          ) : null}
        </div>
        {node.text ? (
          <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed">{node.text}</p>
        ) : null}
        {renderMedia(node)}
        <div className="mt-2 flex items-center gap-3">
          {renderVoteBar(node)}
          {node.depth < 5 ? (
            <button
              type="button"
              onClick={() => setReplyTo(replyTo === node.id ? null : node.id)}
              className="flex min-h-11 items-center gap-1 px-2 text-xs text-muted-foreground hover:text-foreground sm:min-h-0 sm:px-0"
            >
              <MessageCircle className="h-3.5 w-3.5" /> Reply
            </button>
          ) : null}
          {node.userId === userId ? (
            <button
              type="button"
              onClick={() => void deletePost(node.id)}
              className="inline-flex min-h-11 items-center px-2 text-xs text-muted-foreground hover:text-destructive sm:min-h-0 sm:px-0"
            >
              Delete
            </button>
          ) : null}
        </div>
        {replyTo === node.id ? (
          <div className="mt-2 flex gap-2">
            <input
              autoFocus
              placeholder="Write a reply…"
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              className="h-9 min-w-0 flex-1 rounded-full border border-border bg-card px-4 text-base outline-none sm:text-xs focus:border-orange"
              onKeyDown={(e) => {
                if (e.key === "Enter") void addReply(node.id, replyText);
              }}
            />
            <button
              onClick={() => void addReply(node.id, replyText)}
              disabled={!replyText.trim()}
              className="rounded-full bg-foreground px-4 text-xs font-semibold text-background disabled:opacity-40"
            >
              Reply
            </button>
          </div>
        ) : null}
        {!collapsed ? (
          <div className="mt-3 space-y-4">{node.children.map(renderCommentNode)}</div>
        ) : (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {node.children.length} {node.children.length === 1 ? "reply" : "replies"} hidden
          </p>
        )}
      </div>
    );
  };

  const postsListNode = (
    <div className="mt-5 space-y-3">
            {loading ? (
              <div className="py-10 text-center">
                <Loader className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : null}
            {!loading && displayPosts.length === 0 && !panelActive && !threadPost && !(isSearching && searchTab !== "posts") ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {isSearching
                  ? "No results."
                  : authorView
                    ? "This member hasn't posted anything yet."
                    : communityView
                      ? "No posts in this community yet. Be the first."
                      : tab === "mine"
                        ? "You haven't posted yet — switch to For you to share one."
                        : tab === "liked"
                          ? "Posts and comments you upvote will show up here."
                          : tab === "following"
                            ? "Posts from people you follow will show up here. Head to Explore to find people."
                            : tab === "explore"
                              ? "Nothing to explore yet. Check back once people start posting."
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
                {post.communityId ? (
                  <button
                    type="button"
                    onClick={() => void openCommunity(post.communityId!)}
                    className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[10px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Users className="h-3 w-3 text-orange" />
                    {communityNameFor(post.communityId)}
                  </button>
                ) : null}
                {communityView?.sticky_post_id === post.id ? (
                  <span className="mb-3 inline-flex items-center gap-1 rounded-full bg-orange px-2.5 py-1 text-[10px] font-bold text-ink">
                    <Pin className="h-3 w-3" /> Pinned
                  </span>
                ) : null}
                {post.flair ? (
                  <span className="mb-3 ml-1 inline-flex rounded-full bg-secondary px-2.5 py-1 text-[10px] font-semibold text-muted-foreground">
                    {post.flair}
                  </span>
                ) : null}
                <div className="flex items-center justify-between gap-3">
                  <HoverProfile
                    userId={post.userId}
                    name={post.author}
                    isMe={post.userId === userId}
                    onOpen={() => void openAuthor(post.userId, post.author)}
                    onToggleFollow={(id) => void toggleFollowUser(id)}
                  >
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void openAuthor(post.userId, post.author)}
                      aria-label={`Open ${post.author}'s account page`}
                      className="shrink-0 rounded-xl transition-opacity hover:opacity-90"
                    >
                      <Avatar url={post.avatarUrl} name={post.author} className="h-9 w-9" textClassName="text-[10px]" />
                    </button>
                    <div>
                      <button
                        type="button"
                        onClick={() => void openAuthor(post.userId, post.author)}
                        className="block max-w-full truncate text-sm font-semibold hover:underline"
                      >
                        {post.author}
                        {post.accountKind !== "real" ? (
                          <span className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                            {post.accountKind}
                          </span>
                        ) : null}
                      </button>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        {new Date(post.timestamp).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                        })}
                        {post.authorKarma !== 0 ? ` · ${formatKarma(post.authorKarma)} karma` : ""}
                      </p>
                    </div>
                  </div>
                  </HoverProfile>
                  <div className="relative">
                    <button
                      onClick={() => setMenuOpen(menuOpen === post.id ? null : post.id)}
                      className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
                      aria-label="Post menu"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                    {menuOpen === post.id ? (
                      <div className="absolute right-0 top-9 z-20 w-44 rounded-2xl border border-border bg-card p-1 shadow-card">
                        {isModFor(post.communityId) && post.communityId && !post.parentId ? (
                          <>
                            <button
                              onClick={() => void toggleSticky(post)}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs hover:bg-secondary"
                            >
                              <Pin className="h-3.5 w-3.5" />
                              {(communities.find((c) => c.id === post.communityId)?.sticky_post_id ??
                                communityView?.sticky_post_id) === post.id
                                ? "Unpin post"
                                : "Pin post"}
                            </button>
                            {post.userId !== userId ? (
                              <button
                                onClick={() => void modRemove(post.id)}
                                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs text-destructive hover:bg-secondary"
                              >
                                <Trash2 className="h-3.5 w-3.5" /> Remove post
                              </button>
                            ) : null}
                          </>
                        ) : null}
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
                  <p className="mt-4 whitespace-pre-wrap break-words text-[15px] leading-relaxed">
                    {post.text}
                  </p>
                ) : null}

                {renderMedia(post)}
                {renderPoll(post)}

                <div className="mt-5 flex items-center gap-4 border-t border-border pt-4">
                  {renderVoteBar(post)}
                  <button
                    onClick={() => void openThread(post.rootId || post.id)}
                    className="flex min-h-11 items-center gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground sm:min-h-0 sm:px-0"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {post.replyCount}
                  </button>
                  {!post.parentId ? (
                    <button
                      onClick={() => reshare(post.id)}
                      disabled={resharing === post.id}
                      className="flex min-h-11 items-center gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground sm:min-h-0 sm:px-0"
                    >
                      {resharing === post.id ? (
                        <Loader className="h-4 w-4 animate-spin" />
                      ) : (
                        <Repeat2 className="h-4 w-4" />
                      )}
                      {post.reshareCount}
                    </button>
                  ) : null}
                </div>

              </article>
            ))}
          </div>
  );

  const leftRailBody = (
    <>
              <section className="cursor-pointer rounded-2xl border border-border bg-card p-4 transition-colors hover:border-foreground/30" aria-label="Your progress" title="View your progress" onClick={() => setProgressOpen(true)}>
                <p className="label-micro text-muted-foreground">Your progress</p>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div>
                    <p className="text-base font-semibold">{myStats?.posts ?? "—"}</p>
                    <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Posts</p>
                  </div>
                  <div>
                    <p className="text-base font-semibold">{myStats?.likes ?? "—"}</p>
                    <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Score received</p>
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
                <button type="button" onClick={() => selectTab("feed")} className={navClass(tab === "feed" && !isSearching && !authorView && !communityView)}>
                  <Home className="h-4 w-4 shrink-0" /> For you
                </button>
                <button type="button" onClick={() => selectTab("following")} className={navClass(tab === "following" && !isSearching)}>
                  <UserCheck className="h-4 w-4 shrink-0" /> Following
                </button>
                <button type="button" onClick={() => selectTab("explore")} className={navClass(tab === "explore" && !isSearching)}>
                  <Compass className="h-4 w-4 shrink-0" /> Explore
                </button>
                <button type="button" onClick={() => selectTab("mine")} className={navClass(tab === "mine" && !isSearching)}>
                  <User className="h-4 w-4 shrink-0" /> Your posts
                </button>
                <button type="button" onClick={() => selectTab("liked")} className={navClass(tab === "liked" && !isSearching)}>
                  <ArrowUp className="h-4 w-4 shrink-0" /> Upvoted
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMessagesOpen(true);
                    void loadDmConversations();
                  }}
                  className={navClass(false)}
                >
                  <MessageCircle className="h-4 w-4 shrink-0" /> Messages
                  {dmTotalUnread > 0 ? (
                    <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-orange px-1.5 text-[10px] font-bold text-ink">
                      {dmTotalUnread > 9 ? "9+" : dmTotalUnread}
                    </span>
                  ) : null}
                </button>
              </nav>

              <div className="space-y-1 rounded-2xl border border-border bg-card p-2">
                <button type="button" onClick={() => setComposeOpen(true)} className={navClass(false)}>
                  <PenLine className="h-4 w-4 shrink-0" /> New post
                </button>
                <div className="flex items-center gap-2 rounded-xl px-3 py-2">
                  <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <input
                    data-community-search
                    type="text"
                    placeholder="Search…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleSearch();
                      if (e.key === "Escape") {
                        setSearchQuery("");
                        setSearchResults([]);
                        setSearchUsersList([]);
                        setSearchCommunitiesList([]);
                        setIsSearching(false);
                      }
                    }}
                    className="min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm placeholder:text-muted-foreground"
                  />
                </div>
              </div>

              <section className="cursor-pointer rounded-2xl border border-border bg-card p-4 transition-colors hover:border-foreground/30" aria-label="Your week" title="View your week" onClick={() => setWeekOpen(true)}>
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

              <section className="rounded-2xl border border-border bg-card p-4" aria-label="Your communities">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <Users className="h-4 w-4 text-orange" /> Your communities
                </p>
                {joinedCommunities.length > 0 ? (
                  <div className="mt-2 space-y-1">
                    {joinedCommunities.slice(0, 5).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => void openCommunity(c.id)}
                        className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-secondary"
                      >
                        <span className="truncate text-sm font-medium">{c.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {c.member_count} {c.member_count === 1 ? "member" : "members"}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-muted-foreground">You haven't joined any yet.</p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    selectTab("explore");
                    setExploreSection("communities");
                  }}
                  className="mt-2 text-xs font-semibold text-orange hover:underline"
                >
                  Discover communities
                </button>
              </section>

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
    </>
  );

  const rightRailBody = (
    <>
            {topPost ? (
              <section className="cursor-pointer rounded-2xl border border-border bg-card p-4 transition-colors hover:border-foreground/30" aria-label="Top post this week" title="Open this post" onClick={() => topPost && void openThread(topPost.id)}>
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
                    <ArrowUp className="h-3 w-3" /> {formatKarma(topPost.score)}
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
                  onClick={() => void openThread(topPost.id)}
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
                      onClick={() => void openThread(post.id)}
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
                            <ArrowUp className="h-3 w-3" /> {formatKarma(post.score)}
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

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="Top communities">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Users className="h-4 w-4 text-orange" /> Top communities
              </p>
              {topCommunities.length > 0 ? (
                <div className="mt-3 space-y-1">
                  {topCommunities.map((c) => (
                    <div key={c.id} className="flex items-center gap-2.5 px-2 py-2">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-ink">
                        {(c.name[0] ?? "C").toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => void openCommunity(c.id)}
                          className="block max-w-full truncate text-xs font-semibold hover:underline"
                        >
                          {c.name}
                        </button>
                        <span className="block text-[11px] text-muted-foreground">
                          {c.member_count} {c.member_count === 1 ? "member" : "members"} ·{" "}
                          {c.week_post_count} posts this week
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void toggleJoinCommunity(c.id); }}
                        className={cn(
                          "shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors",
                          c.joined_by_me
                            ? "border border-border text-muted-foreground hover:text-foreground"
                            : "bg-foreground text-background hover:opacity-85",
                        )}
                      >
                        {c.joined_by_me ? "Joined" : "Join"}
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  No communities yet — create one from Explore.
                </p>
              )}
            </section>

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="Streak leaderboard">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Flame className="h-4 w-4 text-orange" /> Streak leaderboard
              </p>
              <div className="mt-3 space-y-1">
                {lbRows.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No streaks yet — log today's workout to get on the board.
                  </p>
                ) : (
                  lbRows.slice(0, 5).map((row) => (
                    <button
                      key={row.user_id}
                      type="button"
                      onClick={() => openAuthor(row.user_id, row.name)}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-secondary",
                        row.is_me && "bg-orange/10",
                      )}
                    >
                      <span
                        className={cn(
                          "w-5 text-xs font-bold tabular-nums",
                          row.rank <= 3 ? "text-orange" : "text-muted-foreground",
                        )}
                      >
                        {row.rank}
                      </span>
                      <Avatar
                        url={row.avatar_url ?? null}
                        name={row.name}
                        className="h-7 w-7"
                        textClassName="text-[10px]"
                      />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {row.name}
                      </span>
                      <span className="flex items-center gap-1 text-xs font-semibold tabular-nums">
                        <Flame className="h-3.5 w-3.5 text-orange" />
                        {row.streak}d
                      </span>
                    </button>
                  ))
                )}
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
                <p className="text-[11px] text-muted-foreground">
                  {lbMyRank ? (
                    <>
                      Your rank <span className="font-semibold text-foreground">#{lbMyRank}</span>
                      {" · "}
                      {lbMyStreak}d streak
                    </>
                  ) : (
                    "Log today to join the board"
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setLbDialogOpen(true);
                    void loadLeaderboard();
                  }}
                  className="text-[11px] font-semibold text-orange hover:underline"
                >
                  View all
                </button>
              </div>
            </section>

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="Who to follow">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <UserPlus className="h-4 w-4 text-orange" /> Who to follow
              </p>
              {suggestedUsers.length > 0 ? (
                <div className="mt-3 space-y-1">{suggestedUsers.slice(0, 4).map(renderAccountRow)}</div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  You're following everyone active, or no one's posted yet.
                </p>
              )}
            </section>

            <section className="rounded-2xl border border-border bg-card p-4" aria-label="Exercise cue of the day">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Dumbbell className="h-4 w-4 text-orange" /> Exercise cue of the day
              </p>
              <button
                type="button"
                onClick={() => setCueOpen(true)}
                className="-mx-2 mt-1 block w-full rounded-xl px-2 py-2 text-left transition-colors hover:bg-secondary"
              >
                <p className="truncate text-sm font-semibold">{exerciseCue.name}</p>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  <span className="font-medium text-foreground">Tip:</span> {exerciseCue.tips}
                </p>
                <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">Watch:</span> {exerciseCue.mistakes}
                </p>
              </button>
            </section>
    </>
  );

  return (
    <MobileShell wide>
      <div className="mx-auto w-full min-w-0 max-w-[1400px] overflow-x-clip px-5 pb-6 pt-8 lg:px-8 lg:pt-12">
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
            <div className="sticky top-6 flex max-h-[calc(100vh-3rem)] flex-col gap-4">
              <div className="min-w-0 flex-1 space-y-4 overflow-y-auto pb-1 pr-1">
              {leftRailBody}
              </div>

              <button
                type="button"
                onClick={() => void openAuthor(userId, displayName)}
                aria-label="Open your account page"
                className="flex w-full shrink-0 items-center gap-3 rounded-2xl border border-border bg-card p-3 text-left transition-colors hover:border-foreground/30"
              >
                <Avatar url={profile?.avatarUrl} name={displayName} className="h-10 w-10" textClassName="text-xs" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{displayName}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {user?.email ?? "Community member"}
                  </span>
                </span>
                <MoreHorizontal className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            </div>
          </aside>

          <div className="mb-3 grid grid-cols-2 gap-2 lg:hidden">
            <Sheet>
              <SheetTrigger asChild>
                <button type="button" className="flex h-11 w-full min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border px-2 text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors hover:border-foreground/30 hover:text-foreground">
                  <Menu className="h-4 w-4" /> Menu
                </button>
              </SheetTrigger>
              <SheetContent side="left" className="w-[85vw] max-w-sm overflow-y-auto p-0">
                <SheetHeader className="border-b border-border px-5 py-4">
                  <SheetTitle className="flex items-center gap-2 text-base">
                    <Menu className="h-4 w-4" /> Community
                  </SheetTitle>
                </SheetHeader>
                <div className="space-y-4 p-4">{leftRailBody}</div>
              </SheetContent>
            </Sheet>
            <Sheet>
              <SheetTrigger asChild>
                <button type="button" className="flex h-11 w-full min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border px-2 text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors hover:border-foreground/30 hover:text-foreground">
                  <Compass className="h-4 w-4" /> Discover
                </button>
              </SheetTrigger>
              <SheetContent side="right" className="w-[85vw] max-w-sm overflow-y-auto p-0">
                <SheetHeader className="border-b border-border px-5 py-4">
                  <SheetTitle className="flex items-center gap-2 text-base">
                    <Compass className="h-4 w-4" /> Discover
                  </SheetTitle>
                </SheetHeader>
                <div className="space-y-4 p-4">{rightRailBody}</div>
              </SheetContent>
            </Sheet>
          </div>

          <section
            className="min-w-0 max-w-full overflow-hidden rounded-[2rem] border border-border bg-card p-5 sm:p-6 lg:p-8"
            aria-label="Community feed"
          >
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
                        {n.actor_name || String(n.actor_id ?? "").split(":").pop()}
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

          <div className="flex gap-2 lg:hidden">
            <div className="flex flex-1 items-center gap-2 rounded-full border border-border bg-background px-4">
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <input
                data-community-search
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
                className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none sm:text-sm placeholder:text-muted-foreground"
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
              className="mt-4 flex gap-1 overflow-x-auto rounded-full border border-border bg-background p-1 lg:hidden"
              role="tablist"
              aria-label="Feed views"
            >
              {(
                [
                  ["feed", "For you"],
                  ["following", "Following"],
                  ["explore", "Explore"],
                  ["mine", "Your posts"],
                  ["liked", "Upvoted"],
                  ["leaderboard", "Streaks"],
                  ["messages", "Messages"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value && !authorView && !communityView}
                  onClick={() => {
                    if (value === "leaderboard") {
                      setLbDialogOpen(true);
                      void loadLeaderboard();
                    } else if (value === "messages") {
                      setMessagesOpen(true);
                      void loadDmConversations();
                    } else {
                      selectTab(value);
                    }
                  }}
                  className={`shrink-0 flex-1 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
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

          {(tab === "feed" || !!communityView) && !authorView && !isSearching ? (
            <>
              <div className="mt-4 rounded-2xl border border-border bg-background p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="label-micro text-muted-foreground">New post</p>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={composerCommunity}
                  onChange={(e) => {
                    setComposerCommunity(e.target.value);
                    setComposerFlair("");
                  }}
                  aria-label="Post to community"
                  className="rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground outline-none"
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
                {composerCommunityMeta?.flairs && composerCommunityMeta.flairs.length > 0 ? (
                  <select
                    value={composerFlair}
                    onChange={(e) => setComposerFlair(e.target.value)}
                    aria-label="Post flair"
                    className="rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground outline-none"
                  >
                    <option value="">No flair</option>
                    {composerCommunityMeta.flairs.map((flair) => (
                      <option key={flair} value={flair}>
                        {flair}
                      </option>
                    ))}
                  </select>
                ) : null}
                <button
                  type="button"
                  onClick={() => setPollMode((prev) => !prev)}
                  aria-pressed={pollMode}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                    pollMode
                      ? "border-orange text-orange"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Vote className="h-3 w-3" /> Poll
                </button>
              </div>
            </div>
            <textarea
              ref={composerRef}
              placeholder={pollMode ? "Ask a question…" : "What happened today?"}
              value={newPost}
              onChange={(e) => setNewPost(e.target.value)}
              className="mt-2 w-full resize-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
              rows={3}
            />
            {pollMode ? (
              <div className="mt-2 space-y-1.5">
                {pollOptions.map((option, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={option}
                      maxLength={80}
                      onChange={(e) =>
                        setPollOptions((prev) =>
                          prev.map((value, i) => (i === index ? e.target.value : value)),
                        )
                      }
                      placeholder={`Option ${index + 1}`}
                      className="h-9 min-w-0 flex-1 rounded-full border border-border bg-card px-3.5 text-base outline-none sm:text-xs focus:border-orange"
                    />
                    {pollOptions.length > 2 ? (
                      <button
                        type="button"
                        aria-label={`Remove option ${index + 1}`}
                        onClick={() =>
                          setPollOptions((prev) => prev.filter((_, i) => i !== index))
                        }
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                ))}
                {pollOptions.length < 4 ? (
                  <button
                    type="button"
                    onClick={() => setPollOptions((prev) => [...prev, ""])}
                    className="flex items-center gap-1 text-xs font-semibold text-orange hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add option
                  </button>
                ) : null}
              </div>
            ) : null}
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
                  disabled={uploading || pollMode || attachments.length >= 4}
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
            <>
              <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
                <span>Results for "{searchQuery}"</span>
                <button
                  onClick={() => {
                    setSearchQuery("");
                    setSearchResults([]);
                    setSearchUsersList([]);
                    setSearchCommunitiesList([]);
                    setIsSearching(false);
                  }}
                  className="text-orange hover:underline"
                >
                  Clear
                </button>
              </div>
              <div className="mt-3 flex gap-1 rounded-full border border-border bg-background p-1">
                {(
                  [
                    ["posts", "Posts"],
                    ["people", "People"],
                    ["communities", "Communities"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setSearchTab(value)}
                    aria-pressed={searchTab === value}
                    className={cn(
                      "flex-1 rounded-full py-1.5 text-xs font-semibold transition-colors",
                      searchTab === value
                        ? "bg-foreground text-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {searchTab === "people" ? (
                <section className="mt-4 rounded-2xl border border-border bg-background p-4" aria-label="People results">
                  {searchUsersList.length > 0 ? (
                    <div className="space-y-1">{searchUsersList.map(renderAccountRow)}</div>
                  ) : (
                    <p className="py-6 text-center text-sm text-muted-foreground">No people match "{searchQuery}".</p>
                  )}
                </section>
              ) : null}
              {searchTab === "communities" ? (
                <section className="mt-4 rounded-2xl border border-border bg-background p-4" aria-label="Community results">
                  {searchCommunitiesList.length > 0 ? (
                    <div className="space-y-1">
                      {searchCommunitiesList.map((c) => (
                        <div key={c.id} className="flex items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-secondary">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-ink">
                            {(c.name[0] ?? "C").toUpperCase()}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{c.name}</span>
                            {c.description ? (
                              <span className="line-clamp-1 block text-xs text-muted-foreground">{c.description}</span>
                            ) : null}
                            <span className="block text-[11px] text-muted-foreground">
                              {c.member_count} {c.member_count === 1 ? "member" : "members"}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); void toggleJoinCommunity(c.id); }}
                            className={cn(
                              "shrink-0 rounded-full px-3 py-1.5 text-[11px] font-semibold transition-colors",
                              c.joined_by_me
                                ? "border border-border text-muted-foreground hover:text-foreground"
                                : "bg-foreground text-background hover:opacity-85",
                            )}
                          >
                            {c.joined_by_me ? "Joined" : "Join"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void openCommunity(c.id)}
                            className="shrink-0 rounded-full border border-border px-3 py-1.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                          >
                            View
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="py-6 text-center text-sm text-muted-foreground">No communities match "{searchQuery}".</p>
                  )}
                </section>
              ) : null}
            </>
          ) : null}

          <Dialog open={!!dmPartner} onOpenChange={(o) => { if (!o) setDmPartner(null); }}>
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
                            mine ? "bg-orange text-ink" : "bg-secondary text-foreground",
                          )}
                        >
                          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.text}</p>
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
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-orange text-ink transition-transform hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-50"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              )}
            </div>
          ) : null}
          </DialogContent>
        </Dialog>

          <Dialog open={!!authorView} onOpenChange={(o) => { if (!o) closeOverlays(); }}>
          <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
            {authorView ? (
            <div className="mt-4 rounded-2xl border border-border bg-background p-4">
              <div className="mt-3 flex items-center gap-3">
                <Avatar url={authorView.avatarUrl} name={authorView.name} className="h-11 w-11" textClassName="text-sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">
                    {authorView.name}
                    {authorView.accountKind !== "real" ? (
                      <span className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                        {authorView.accountKind}
                      </span>
                    ) : null}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {authorView.postCount} {authorView.postCount === 1 ? "post" : "posts"} ·{" "}
                    {authorView.commentCount} {authorView.commentCount === 1 ? "comment" : "comments"} ·{" "}
                    <button
                      type="button"
                      onClick={() => void loadProfileList("followers")}
                      className="font-semibold text-foreground hover:underline"
                    >
                      {authorView.followerCount} followers
                    </button>{" "}
                    ·{" "}
                    <button
                      type="button"
                      onClick={() => void loadProfileList("following")}
                      className="font-semibold text-foreground hover:underline"
                    >
                      {authorView.followingCount} following
                    </button>
                  </span>
                  <span className="mt-0.5 block text-[11px] font-medium text-orange">
                    {formatKarma(authorView.karma)} karma
                    <span className="font-normal text-muted-foreground">
                      {" "}({formatKarma(authorView.postKarma)} post · {formatKarma(authorView.commentKarma)} comment)
                      {authorView.memberSince
                        ? ` · member since ${new Date(authorView.memberSince.replace(" ", "T").replace(/\+00$/, "+00:00")).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`
                        : ""}
                    </span>
                  </span>
                </span>
                {authorView.userId !== userId ? (
                  <button
                    type="button"
                    onClick={() => void toggleFollowUser(authorView.userId)}
                    className={cn(
                      "flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
                      authorView.followedByMe
                        ? "border border-border text-muted-foreground hover:text-foreground"
                        : "bg-foreground text-background hover:opacity-85",
                    )}
                  >
                    {authorView.followedByMe ? (
                      <UserCheck className="h-3.5 w-3.5" />
                    ) : (
                      <UserPlus className="h-3.5 w-3.5" />
                    )}
                    {authorView.followedByMe ? "Following" : "Follow"}
                  </button>
                ) : null}
                {authorView.userId !== userId &&
                authorView.followedByMe &&
                authorView.followsMe ? (
                  <button
                    type="button"
                    onClick={() =>
                      openDm({
                        userId: authorView.userId,
                        name: authorView.name,
                        avatarUrl: authorView.avatarUrl,
                      })
                    }
                    className="flex shrink-0 items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <MessageCircle className="h-3.5 w-3.5" /> Message
                  </button>
                ) : null}
              </div>
              <div className="mt-3 flex gap-1 rounded-full border border-border bg-card p-1">
                {(
                  [
                    ["posts", "Posts"],
                    ["comments", "Comments"],
                    ["upvoted", "Upvoted"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => void openAuthor(authorView.userId, authorView.name, value)}
                    aria-pressed={profileTab === value}
                    className={cn(
                      "flex-1 rounded-full py-1.5 text-xs font-semibold transition-colors",
                      profileTab === value
                        ? "bg-foreground text-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {authorView && (profileTab === "following" || profileTab === "followers") ? (
            <section
              className="mt-4 rounded-2xl border border-border bg-background p-3"
              aria-label={profileTab === "following" ? "Following accounts" : "Followers"}
            >
              <p className="px-2 text-sm font-semibold">
                {profileTab === "following"
                  ? `${authorView.name} is following (${authorView.followingCount})`
                  : `${authorView.name}'s followers (${authorView.followerCount})`}
              </p>
              {(profileTab === "following" ? profileFollowingList : profileFollowersList).length > 0 ? (
                <div className="mt-2 space-y-1">
                  {(profileTab === "following" ? profileFollowingList : profileFollowersList).map(
                    renderAccountRow,
                  )}
                </div>
              ) : (
                <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                  {profileTab === "following" ? "Not following anyone yet." : "No followers yet."}
                </p>
              )}
            </section>
          ) : null}

          
          </DialogContent>
        </Dialog>

          <Dialog open={!!communityView} onOpenChange={(o) => { if (!o) closeOverlays(); }}>
          <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
            {communityView ? (
            <div className="mt-4 rounded-2xl border border-border bg-background p-4">
              <div className="mt-3 flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-orange font-wordmark text-sm text-ink">
                  {(communityView.name[0] ?? "C").toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{communityView.name}</span>
                  {communityView.description ? (
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      {communityView.description}
                    </span>
                  ) : null}
                  <span className="mt-1 block text-[11px] text-muted-foreground">
                    {communityView.member_count}{" "}
                    {communityView.member_count === 1 ? "member" : "members"} ·{" "}
                    {communityView.post_count}{" "}
                    {communityView.post_count === 1 ? "post" : "posts"} · created by{" "}
                    {communityView.creator_name || "User"}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void toggleJoinCommunity(communityView.id)}
                  className={cn(
                    "shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
                    communityView.joined_by_me
                      ? "border border-border text-muted-foreground hover:text-foreground"
                      : "bg-foreground text-background hover:opacity-85",
                  )}
                >
                  {communityView.joined_by_me ? "Joined" : "Join"}
                </button>
              </div>
              {communityView.rules && communityView.rules.length > 0 ? (
                <div className="mt-3 border-t border-border pt-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    <Shield className="h-3.5 w-3.5 text-orange" /> Community rules
                  </p>
                  <ol className="mt-2 space-y-1">
                    {communityView.rules.map((rule, index) => (
                      <li key={index} className="flex gap-2 text-xs leading-relaxed text-muted-foreground">
                        <span className="font-semibold text-foreground">{index + 1}.</span>
                        <span>{rule}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}
              {communityView.is_mod_by_me ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-orange">
                    <Shield className="h-3.5 w-3.5" /> You're a mod
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setRulesDraft((communityView.rules ?? []).join("\n"));
                      setFlairsDraft((communityView.flairs ?? []).join(", "));
                      setModSettingsOpen((prev) => !prev);
                    }}
                    className="rounded-full border border-border px-3 py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                  >
                    Community settings
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !modQueueOpen;
                      setModQueueOpen(next);
                      if (next) void loadModQueue();
                    }}
                    className="rounded-full border border-border px-3 py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                  >
                    Mod queue{modReports.length > 0 ? ` (${modReports.length})` : ""}
                  </button>
                </div>
              ) : null}
              {communityView.is_mod_by_me && modSettingsOpen ? (
                <div className="mt-3 space-y-2 rounded-xl border border-border bg-card p-3">
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    Rules (one per line)
                  </label>
                  <textarea
                    value={rulesDraft}
                    onChange={(e) => setRulesDraft(e.target.value)}
                    rows={3}
                    maxLength={2000}
                    className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-base outline-none sm:text-xs focus:border-orange"
                    placeholder={"Be kind\nNo spam"}
                  />
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    Flairs (comma separated)
                  </label>
                  <input
                    type="text"
                    value={flairsDraft}
                    onChange={(e) => setFlairsDraft(e.target.value)}
                    maxLength={300}
                    className="h-9 w-full rounded-full border border-border bg-background px-3.5 text-base outline-none sm:text-xs focus:border-orange"
                    placeholder="Form check, PR, Question"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void saveCommunitySettings()}
                      className="rounded-full bg-foreground px-4 py-1.5 text-xs font-semibold text-background hover:opacity-85"
                    >
                      Save settings
                    </button>
                    <button
                      type="button"
                      onClick={() => setModSettingsOpen(false)}
                      className="rounded-full border border-border px-4 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
              {communityView.is_mod_by_me && modQueueOpen ? (
                <div className="mt-3 rounded-xl border border-border bg-card p-3">
                  <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    Report queue
                  </p>
                  {modReports.length > 0 ? (
                    <div className="mt-2 space-y-2">
                      {modReports.map((report) => (
                        <div key={report.id} className="rounded-xl border border-border bg-background p-3">
                          <p className="text-xs text-muted-foreground">
                            <span className="font-semibold text-foreground">{report.author_name || "User"}</span>
                            {" · "}
                            {report.reason}
                          </p>
                          <p className="mt-1 line-clamp-2 text-sm">{report.post_text || "Media post"}</p>
                          <div className="mt-2 flex gap-2">
                            <button
                              type="button"
                              onClick={() => void modRemove(report.post_id)}
                              className="rounded-full bg-destructive px-3 py-1 text-[11px] font-semibold text-white"
                            >
                              Remove post
                            </button>
                            <button
                              type="button"
                              onClick={() => void dismissReport(report)}
                              className="rounded-full border border-border px-3 py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-sm text-muted-foreground">Queue is clear. 🎉</p>
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
            {postsListNode}
          </DialogContent>
        </Dialog>

          <Dialog open={lbDialogOpen} onOpenChange={setLbDialogOpen}>
            <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
            <div className="p-4 sm:p-5">
            <section
              aria-label="Streak leaderboard"
            >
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
                    <p role="alert" className="text-sm text-destructive">{lbError}</p>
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
                          <span className="ml-2 rounded-full bg-orange px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-ink">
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
                  Your rank:{" "}
                  <span className="font-semibold text-foreground">#{lbMyRank}</span> ·{" "}
                  {lbMyStreak}-day streak
                </p>
              ) : null}
            </section>
            </div>
            </DialogContent>
          </Dialog>

          <Dialog open={messagesOpen} onOpenChange={setMessagesOpen}>
            <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
            <div className="p-4 sm:p-5">
            <section
              aria-label="Messages"
            >
              <p className="text-base font-semibold">Messages</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Chat with people you follow back.
              </p>
              <div className="mt-4 space-y-1">
                {dmConversations.length === 0 ? (
                  <div className="py-6 text-center">
                    {dmError ? (
                      <>
                        <p role="alert" className="text-sm text-destructive">{dmError}</p>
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
                          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-orange px-1.5 text-[10px] font-bold text-ink">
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

          {tab === "explore" && !authorView && !communityView && !isSearching ? (
            <div className="mt-4 flex gap-1 overflow-x-auto rounded-full border border-border bg-background p-1">
              {(
                [
                  ["popular", "Popular this week"],
                  ["media", "Media"],
                  ["topics", "Topics"],
                  ["people", "People to check out"],
                  ["communities", "Communities"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setExploreSection(value)}
                  aria-pressed={exploreSection === value}
                  className={cn(
                    "shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
                    exploreSection === value
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}

          {explorePanelActive && exploreSection === "topics" ? (
            <section className="mt-4 rounded-2xl border border-border bg-background p-4" aria-label="Explore topics">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Hash className="h-4 w-4 text-orange" /> Topics
              </p>
              {exploreTopics.length > 0 ? (
                <div className="mt-2 space-y-1">
                  {exploreTopics.map(([tag, count]) => (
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
                <p className="mt-2 text-sm text-muted-foreground">
                  No hashtags in recent posts yet. Add one like #legday to a post.
                </p>
              )}
            </section>
          ) : null}

          {explorePanelActive && exploreSection === "people" ? (
            <section className="mt-4 rounded-2xl border border-border bg-background p-4" aria-label="People to check out">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Users className="h-4 w-4 text-orange" /> People to check out
              </p>
              {suggestedUsers.length > 0 ? (
                <div className="mt-2 space-y-1">{suggestedUsers.map(renderAccountRow)}</div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  Everyone here is already followed or no one's posted yet.
                </p>
              )}
            </section>
          ) : null}

          {explorePanelActive && exploreSection === "communities" ? (
            <section className="mt-4 rounded-2xl border border-border bg-background p-4" aria-label="Communities">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Users className="h-4 w-4 text-orange" /> Communities
              </p>
              <div className="mt-3 space-y-2 rounded-xl border border-border bg-card p-3">
                <input
                  type="text"
                  value={newCommunityName}
                  onChange={(e) => setNewCommunityName(e.target.value)}
                  placeholder="Community name"
                  maxLength={60}
                  className="h-9 w-full rounded-full border border-border bg-background px-3.5 text-base outline-none sm:text-xs focus:border-orange"
                />
                <input
                  type="text"
                  value={newCommunityDesc}
                  onChange={(e) => setNewCommunityDesc(e.target.value)}
                  placeholder="What is this community about? (optional)"
                  maxLength={240}
                  className="h-9 w-full rounded-full border border-border bg-background px-3.5 text-base outline-none sm:text-xs focus:border-orange"
                />
                <button
                  type="button"
                  onClick={() => void submitCreateCommunity()}
                  disabled={creatingCommunity || newCommunityName.trim().length < 2}
                  className="rounded-full bg-foreground px-4 py-1.5 text-xs font-semibold text-background transition-opacity hover:opacity-85 disabled:opacity-40"
                >
                  {creatingCommunity ? "Creating…" : "Create community"}
                </button>
              </div>
              {communities.length > 0 ? (
                <div className="mt-2 space-y-1">
                  {communities.map((c) => (
                    <div
                      key={c.id}
                      onClick={() => void openCommunity(c.id)}
                      className="flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-secondary"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-ink">
                        {(c.name[0] ?? "C").toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{c.name}</span>
                        {c.description ? (
                          <span className="line-clamp-1 block text-xs text-muted-foreground">
                            {c.description}
                          </span>
                        ) : null}
                        <span className="block text-[11px] text-muted-foreground">
                          {c.member_count} {c.member_count === 1 ? "member" : "members"} ·{" "}
                          {c.week_post_count} {c.week_post_count === 1 ? "post" : "posts"} this week
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void toggleJoinCommunity(c.id); }}
                        className={cn(
                          "shrink-0 rounded-full px-3 py-1.5 text-[11px] font-semibold transition-colors",
                          c.joined_by_me
                            ? "border border-border text-muted-foreground hover:text-foreground"
                            : "bg-foreground text-background hover:opacity-85",
                        )}
                      >
                        {c.joined_by_me ? "Joined" : "Join"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void openCommunity(c.id)}
                        className="shrink-0 rounded-full border border-border px-3 py-1.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                      >
                        View
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">No communities yet — create the first one above.</p>
              )}
            </section>
          ) : null}

          {tab === "following" && !isSearching && !authorView && !communityView && !threadPost ? (
            <div className="mt-4">
              <div className="flex gap-1 rounded-full border border-border bg-background p-1">
                {(
                  [
                    ["posts", "Posts"],
                    ["accounts", `Accounts (${followingAccountsList.length})`],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setFollowingView(value)}
                    aria-pressed={followingView === value}
                    className={cn(
                      "flex-1 rounded-full py-1.5 text-xs font-semibold transition-colors",
                      followingView === value
                        ? "bg-foreground text-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {followingView === "accounts" ? (
                <section
                  className="mt-3 rounded-2xl border border-border bg-background p-3"
                  aria-label="Accounts you follow"
                >
                  <p className="px-2 text-sm font-semibold">Accounts you follow</p>
                  {followingAccountsList.length > 0 ? (
                    <div className="mt-2 space-y-1">
                      {followingAccountsList.map(renderAccountRow)}
                    </div>
                  ) : (
                    <div className="px-2 py-6 text-center">
                      <p className="text-sm text-muted-foreground">
                        You haven't followed anyone yet.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          selectTab("explore");
                          setExploreSection("people");
                        }}
                        className="mt-2 text-xs font-semibold text-orange hover:underline"
                      >
                        Explore people to follow
                      </button>
                    </div>
                  )}
                </section>
              ) : null}
            </div>
          ) : null}

          {!threadPost && !isSearching && !panelActive && !authorView && (tab === "feed" || !!communityView) ? (
            <div className="mt-4">
              <div className="flex gap-1 overflow-x-auto rounded-full border border-border bg-background p-1">
                {(
                  [
                    ["best", "Best"],
                    ["hot", "Hot"],
                    ["new", "New"],
                    ["top", "Top"],
                    ["rising", "Rising"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setSort(value)}
                    aria-pressed={sort === value}
                    className={cn(
                      "shrink-0 flex-1 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
                      sort === value
                        ? "bg-foreground text-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {sort === "top" ? (
                <div className="mt-2 flex gap-1 overflow-x-auto rounded-full border border-border bg-background p-1">
                  {(
                    [
                      ["day", "Today"],
                      ["week", "This week"],
                      ["month", "This month"],
                      ["all", "All time"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setTopWindow(value)}
                      aria-pressed={topWindow === value}
                      className={cn(
                        "shrink-0 flex-1 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold transition-colors",
                        topWindow === value
                          ? "bg-foreground text-background"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <Dialog open={!!threadPost} onOpenChange={(o) => { if (!o) closeThread(); }}>
          <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
            {threadPost ? (
            <div className="space-y-4 p-4 sm:p-5">
              <article className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                {threadPost.communityId ? (
                  <button
                    type="button"
                    onClick={() => void openCommunity(threadPost.communityId!)}
                    className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[10px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <Users className="h-3 w-3 text-orange" />
                    {communityNameFor(threadPost.communityId)}
                  </button>
                ) : null}
                {threadPost.flair ? (
                  <span className="mb-3 ml-1 inline-flex rounded-full bg-secondary px-2.5 py-1 text-[10px] font-semibold text-muted-foreground">
                    {threadPost.flair}
                  </span>
                ) : null}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void openAuthor(threadPost.userId, threadPost.author)}
                    aria-label={`Open ${threadPost.author}'s account page`}
                    className="shrink-0 rounded-xl transition-opacity hover:opacity-90"
                  >
                    <Avatar url={threadPost.avatarUrl} name={threadPost.author} className="h-9 w-9" textClassName="text-[10px]" />
                  </button>
                  <div>
                    <button
                      type="button"
                      onClick={() => void openAuthor(threadPost.userId, threadPost.author)}
                      className="block max-w-full truncate text-sm font-semibold hover:underline"
                    >
                      {threadPost.author}
                      {threadPost.accountKind !== "real" ? (
                        <span className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {threadPost.accountKind}
                        </span>
                      ) : null}
                    </button>
                    <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                      {new Date(threadPost.timestamp).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                      })}
                      {threadPost.authorKarma !== 0 ? ` · ${formatKarma(threadPost.authorKarma)} karma` : ""}
                    </p>
                  </div>
                </div>
                {threadPost.card ? <ShareCardView card={threadPost.card} className="mt-4" /> : null}
                {threadPost.text ? (
                  <p className="mt-4 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{threadPost.text}</p>
                ) : null}
                {renderMedia(threadPost)}
                {renderPoll(threadPost)}
                <div className="mt-5 flex items-center gap-4 border-t border-border pt-4">
                  {renderVoteBar(threadPost)}
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <MessageCircle className="h-4 w-4" /> {threadPost.replyCount}
                  </span>
                  {!threadPost.parentId ? (
                    <button
                      onClick={() => void reshare(threadPost.id)}
                      disabled={resharing === threadPost.id}
                      className="flex min-h-11 items-center gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground sm:min-h-0 sm:px-0"
                    >
                      {resharing === threadPost.id ? (
                        <Loader className="h-4 w-4 animate-spin" />
                      ) : (
                        <Repeat2 className="h-4 w-4" />
                      )}
                      {threadPost.reshareCount}
                    </button>
                  ) : null}
                </div>
              </article>

              <div className="flex gap-2">
                <input
                  placeholder="Join the conversation…"
                  value={rootReplyText}
                  onChange={(e) => setRootReplyText(e.target.value)}
                  className="h-10 min-w-0 flex-1 rounded-full border border-border bg-background px-4 text-base outline-none sm:text-sm focus:border-orange"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void addReply(threadPost.id, rootReplyText);
                  }}
                />
                <button
                  onClick={() => void addReply(threadPost.id, rootReplyText)}
                  disabled={!rootReplyText.trim()}
                  className="rounded-full bg-foreground px-4 text-xs font-semibold text-background disabled:opacity-40"
                >
                  Comment
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-xs font-semibold text-muted-foreground">Sort comments:</span>
                {(
                  [
                    ["best", "Best"],
                    ["new", "New"],
                    ["top", "Top"],
                    ["controversial", "Controversial"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setCommentSort(value)}
                    aria-pressed={commentSort === value}
                    className={cn(
                      "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
                      commentSort === value
                        ? "bg-foreground text-background"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {threadComments.length > 0 ? (
                <div className="space-y-4">{threadComments.map(renderCommentNode)}</div>
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  No comments yet — be the first.
                </p>
              )}
            </div>
          ) : null}
          </DialogContent>
        </Dialog>

          {!authorView && !communityView && tab !== "leaderboard" && tab !== "messages" ? postsListNode : null}
        </section>

        <aside className="hidden lg:block">
          <div className="sticky top-6 space-y-4">
            {rightRailBody}
          </div>
        </aside>
        </div>
      </div>

      <Dialog open={progressOpen} onOpenChange={setProgressOpen}>
        <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:rounded-[2rem]">
          <div className="p-6 sm:p-8">
            <p className="label-micro text-muted-foreground">Your progress</p>
            <div className="mt-5 grid grid-cols-3 gap-3 text-center">
              <div className="rounded-2xl bg-secondary/70 p-4">
                <p className="text-2xl font-semibold tabular-nums">{myStats?.posts ?? "—"}</p>
                <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Posts</p>
              </div>
              <div className="rounded-2xl bg-secondary/70 p-4">
                <p className="text-2xl font-semibold tabular-nums">{myStats?.likes ?? "—"}</p>
                <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Score received</p>
              </div>
              <div className="rounded-2xl bg-secondary/70 p-4">
                <p className="text-2xl font-semibold tabular-nums">{myStats?.replies ?? "—"}</p>
                <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Replies</p>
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

      <Dialog open={weekOpen} onOpenChange={setWeekOpen}>
        <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:rounded-[2rem]">
          <div className="p-6 sm:p-8">
            <p className="label-micro text-muted-foreground">Your week</p>
            {weekStats ? (
              <>
                <div className="mt-5 grid grid-cols-2 gap-3 text-center">
                  <div className="rounded-2xl bg-secondary/70 p-4">
                    <p className="text-2xl font-semibold tabular-nums">{weekStats.workouts}</p>
                    <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Workouts</p>
                  </div>
                  <div className="rounded-2xl bg-secondary/70 p-4">
                    <p className="text-2xl font-semibold tabular-nums">{weekStats.loggedDays}/7</p>
                    <p className="mt-1 text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Days logged</p>
                  </div>
                </div>
                <div className="mt-5 space-y-1">
                  {[...last7()].reverse().map((log) => (
                    <div key={log.date} className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm hover:bg-secondary">
                      <span className="w-20 shrink-0 font-medium tabular-nums">{log.date.slice(5)}</span>
                      <span className={cn("flex items-center gap-1", log.workoutDone ? "text-orange" : "text-muted-foreground")}>
                        {log.workoutDone ? <Check className="h-4 w-4" /> : <span className="h-4 w-4" />}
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
              <p className="mt-4 text-sm text-muted-foreground">Log a workout to see your week here.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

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
                        setPollOptions((prev) => prev.map((o, i) => (i === index ? e.target.value : o)))
                      }
                      placeholder={`Option ${index + 1}`}
                      className="h-10 flex-1 rounded-full border border-border bg-background px-3.5 text-sm outline-none focus:border-orange"
                    />
                  </div>
                ))}
              </div>
            ) : null}
            {attachments.length > 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">{attachments.length} media attached</p>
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
                className="ml-auto inline-flex min-h-10 items-center rounded-full bg-orange px-6 text-sm font-semibold text-ink disabled:pointer-events-none disabled:opacity-50"
              >
                {pollMode ? "Post poll" : "Post"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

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

    </MobileShell>
  );
}
