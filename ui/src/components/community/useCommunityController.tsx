import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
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
import { ShareCardView } from "@/components/ShareCard";
import { Avatar } from "@/components/Avatar";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/utils/cn";
import type {
  CommentSort,
  CommunityMeta,
  CommunityNotification,
  CommunityReport,
  DmConversation,
  DmMessage,
  SortMode,
  StreakLeaderboardRow,
  SuggestedUser,
  TopWindow,
  UploadedMedia,
} from "@/utils/community";
import { useAuth } from "@/utils/oauth";
import { useProfile, calcTargets, GOAL_LABEL } from "@/utils/profile";
import { computeStreak, last7, mergeServerLogs } from "@/utils/habits";
import { fetchLogRange } from "@/services/sync";
import { EXERCISE_LIBRARY } from "@/utils/workouts";
import {
  HoverProfile,
  formatKarma,
  toCommunityView,
  toThreadNode,
  applyVoteLocal,
  mapThreadNodes,
  type CommunityPostView,
  type ThreadNode,
  type Tab,
  type ExploreSection,
} from "@/components/community/community-shared";

export function useCommunityController() {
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
  const [weekStats, setWeekStats] = useState<{
    workouts: number;
    loggedDays: number;
    streak: number;
  } | null>(null);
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
    },
    [sort, topWindow],
  );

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
      applyFollowResult(
        targetUserId,
        result.toggleFollow.following,
        result.toggleFollow.follower_count,
      );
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
      const { my_vote: myVote, score, up_count: upCount, down_count: downCount } = result.setVote;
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
    setSearchCommunitiesList((prev) => prev.map((c) => (c.id === meta.id ? { ...c, ...meta } : c)));
  };

  const saveCommunitySettings = async () => {
    if (!communityView) return;
    try {
      const { community } = await import("@/utils/community");
      const result = await community.updateCommunitySettings(communityView.id, {
        rules: rulesDraft
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
        flairs: flairsDraft
          .split(",")
          .map((f) => f.trim())
          .filter(Boolean),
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
    const current =
      communities.find((c) => c.id === slug)?.sticky_post_id ?? communityView?.sticky_post_id;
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
    (exploreSection === "topics" ||
      exploreSection === "people" ||
      exploreSection === "communities");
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
        b.likes * 2 +
        b.replyCount * 3 +
        b.reshareCount * 5 -
        (a.likes * 2 + a.replyCount * 3 + a.reshareCount * 5),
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
      (a, b) => b.member_count + b.week_post_count * 2 - (a.member_count + a.week_post_count * 2),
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
        <Avatar
          url={person.avatar_url}
          name={person.name}
          className="h-9 w-9"
          textClassName="text-[10px]"
        />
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
          onClick={(e) => {
            e.stopPropagation();
            void toggleFollowUser(person.user_id);
          }}
          className="flex shrink-0 items-center gap-1 rounded-full border border-border px-3 py-1.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
        >
          <UserCheck className="h-3 w-3" /> Following
        </button>
      ) : (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void toggleFollowUser(person.user_id);
          }}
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
        <div
          className={
            poll.question && poll.question !== post.text ? "mt-2 space-y-1.5" : "space-y-1.5"
          }
        >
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
                  mine ? "border-orange font-semibold" : "border-border hover:border-foreground/30",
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
          post.myVote === 1 ? "text-orange" : "text-muted-foreground hover:text-foreground",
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
          post.myVote === -1 ? "text-sky-400" : "text-muted-foreground hover:text-foreground",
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
      <div
        key={node.id}
        className={node.depth > 1 ? "ml-1.5 border-l border-border pl-2 sm:ml-4 sm:pl-3" : ""}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void openAuthor(node.userId, node.author)}
            aria-label={`Open ${node.author}'s account page`}
            className="shrink-0 rounded-lg transition-opacity hover:opacity-90"
          >
            <Avatar
              url={node.avatarUrl}
              name={node.author}
              className="h-7 w-7"
              textClassName="text-[9px]"
            />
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
          <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed">
            {node.text}
          </p>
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
      {!loading &&
      displayPosts.length === 0 &&
      !panelActive &&
      !threadPost &&
      !(isSearching && searchTab !== "posts") ? (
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
            <span className="mb-3 inline-flex items-center gap-1 rounded-full bg-orange px-2.5 py-1 text-[10px] font-bold text-white">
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
                  <Avatar
                    url={post.avatarUrl}
                    name={post.author}
                    className="h-9 w-9"
                    textClassName="text-[10px]"
                  />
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
      <section
        className="cursor-pointer rounded-2xl border border-border bg-card p-4 transition-colors hover:border-foreground/30"
        aria-label="Your progress"
        title="View your progress"
        onClick={() => setProgressOpen(true)}
      >
        <p className="label-micro text-muted-foreground">Your progress</p>
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div>
            <p className="text-base font-semibold">{myStats?.posts ?? "—"}</p>
            <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Posts</p>
          </div>
          <div>
            <p className="text-base font-semibold">{myStats?.likes ?? "—"}</p>
            <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              Score received
            </p>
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

      <nav
        aria-label="Community views"
        className="space-y-1 rounded-2xl border border-border bg-card p-2"
      >
        <button
          type="button"
          onClick={() => selectTab("feed")}
          className={navClass(tab === "feed" && !isSearching && !authorView && !communityView)}
        >
          <Home className="h-4 w-4 shrink-0" /> For you
        </button>
        <button
          type="button"
          onClick={() => selectTab("following")}
          className={navClass(tab === "following" && !isSearching)}
        >
          <UserCheck className="h-4 w-4 shrink-0" /> Following
        </button>
        <button
          type="button"
          onClick={() => selectTab("explore")}
          className={navClass(tab === "explore" && !isSearching)}
        >
          <Compass className="h-4 w-4 shrink-0" /> Explore
        </button>
        <button
          type="button"
          onClick={() => selectTab("mine")}
          className={navClass(tab === "mine" && !isSearching)}
        >
          <User className="h-4 w-4 shrink-0" /> Your posts
        </button>
        <button
          type="button"
          onClick={() => selectTab("liked")}
          className={navClass(tab === "liked" && !isSearching)}
        >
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
            <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-orange px-1.5 text-[10px] font-bold text-white">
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

      <section
        className="cursor-pointer rounded-2xl border border-border bg-card p-4 transition-colors hover:border-foreground/30"
        aria-label="Your week"
        title="View your week"
        onClick={() => setWeekOpen(true)}
      >
        <p className="label-micro text-muted-foreground">Your week</p>
        {weekStats ? (
          <div className="mt-3 grid grid-cols-2 gap-2 text-center">
            <div>
              <p className="text-base font-semibold">{weekStats.workouts}</p>
              <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                Workouts
              </p>
            </div>
            <div>
              <p className="text-base font-semibold">{weekStats.loggedDays}/7</p>
              <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                Days logged
              </p>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Log a workout to see your week here.</p>
        )}
      </section>

      <nav
        className="space-y-1 rounded-2xl border border-border bg-card p-2"
        aria-label="Quick links"
      >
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

      <section
        className="rounded-2xl border border-border bg-card p-4"
        aria-label="Your communities"
      >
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

      <section
        className="rounded-2xl border border-border bg-card p-4"
        aria-label="Trending topics"
      >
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
        <section
          className="cursor-pointer rounded-2xl border border-border bg-card p-4 transition-colors hover:border-foreground/30"
          aria-label="Top post this week"
          title="Open this post"
          onClick={() => topPost && void openThread(topPost.id)}
        >
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Flame className="h-4 w-4 text-orange" /> Top post this week
          </p>
          <div className="mt-3 flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-white">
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

      <section
        className="rounded-2xl border border-border bg-card p-4"
        aria-label="What's happening today"
      >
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
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-white">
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

      <section
        className="rounded-2xl border border-border bg-card p-4"
        aria-label="Top communities"
      >
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Users className="h-4 w-4 text-orange" /> Top communities
        </p>
        {topCommunities.length > 0 ? (
          <div className="mt-3 space-y-1">
            {topCommunities.map((c) => (
              <div key={c.id} className="flex items-center gap-2.5 px-2 py-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-white">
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
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleJoinCommunity(c.id);
                  }}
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

      <section
        className="rounded-2xl border border-border bg-card p-4"
        aria-label="Streak leaderboard"
      >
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
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{row.name}</span>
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

      <section
        className="rounded-2xl border border-border bg-card p-4"
        aria-label="Exercise cue of the day"
      >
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

  return {
    acceptAttachments,
    addPost,
    addReply,
    applyCommunityMeta,
    applyFollowResult,
    attachFiles,
    attachNative,
    attachments,
    authorComments,
    authorPosts,
    authorUpvoted,
    authorView,
    blockUser,
    closeOverlays,
    closeThread,
    collapsedComments,
    commentSort,
    communities,
    communityNameFor,
    communityPosts,
    communityView,
    composeOpen,
    composerCommunity,
    composerCommunityMeta,
    composerFlair,
    composerRef,
    creatingCommunity,
    cueOpen,
    deletePost,
    dismissReport,
    displayName,
    displayPosts,
    dmConversations,
    dmError,
    dmInput,
    dmLastIncomingRef,
    dmLocked,
    dmMessages,
    dmPartner,
    dmSending,
    dmTotalUnread,
    exerciseCue,
    exploreMediaPosts,
    explorePanelActive,
    exploreSection,
    exploreTopics,
    fileInputRef,
    findPostAnywhere,
    flairsDraft,
    focusComposer,
    focusSearch,
    followingAccountsActive,
    followingAccountsList,
    followingPostsList,
    followingView,
    handleSearch,
    isModFor,
    isSearching,
    joinedCommunities,
    lbDialogOpen,
    lbError,
    lbLoading,
    lbMyRank,
    lbMyStreak,
    lbRows,
    leftRailBody,
    likedPostsList,
    loadCommunities,
    loadDmConversations,
    loadDmThread,
    loadExplore,
    loadFeed,
    loadFollowing,
    loadFollowingAccounts,
    loadLeaderboard,
    loadLiked,
    loadMine,
    loadModQueue,
    loadNotifications,
    loadProfileList,
    loadSuggested,
    loading,
    mapEverywhere,
    markAllRead,
    mediaRefreshAt,
    menuOpen,
    messagesOpen,
    modQueueOpen,
    modRemove,
    modReports,
    modSettingsOpen,
    myPostsList,
    myStats,
    navClass,
    newCommunityDesc,
    newCommunityName,
    newPost,
    notifLoading,
    notifications,
    nowMs,
    openAuthor,
    openCommunity,
    openDm,
    openMediaPicker,
    openThread,
    panelActive,
    pinnedCommunityPosts,
    pollMode,
    pollOptions,
    posting,
    posts,
    postsListNode,
    profile,
    profileFollowersList,
    profileFollowingList,
    profileListActive,
    profileTab,
    progressOpen,
    refreshMedia,
    removePostFromLists,
    renderAccountRow,
    renderCommentNode,
    renderMedia,
    renderPoll,
    renderVoteBar,
    replyText,
    replyTo,
    reportPost,
    reshare,
    resharing,
    rightRailBody,
    rootReplyText,
    rulesDraft,
    saveCommunitySettings,
    scoreOf,
    scrollToPost,
    searchCommunitiesList,
    searchInputRef,
    searchQuery,
    searchResults,
    searchTab,
    searchUsersList,
    selectTab,
    sendDm,
    setAttachments,
    setAuthorComments,
    setAuthorPosts,
    setAuthorUpvoted,
    setAuthorView,
    setCollapsedComments,
    setCommentSort,
    setCommunities,
    setCommunityPosts,
    setCommunityView,
    setComposeOpen,
    setComposerCommunity,
    setComposerFlair,
    setCreatingCommunity,
    setCueOpen,
    setDmConversations,
    setDmError,
    setDmInput,
    setDmLocked,
    setDmMessages,
    setDmPartner,
    setDmSending,
    setExploreSection,
    setFlairsDraft,
    setFollowingAccountsList,
    setFollowingPostsList,
    setFollowingView,
    setIsSearching,
    setLbDialogOpen,
    setLbError,
    setLbLoading,
    setLbMyRank,
    setLbMyStreak,
    setLbRows,
    setLikedPostsList,
    setLoading,
    setMenuOpen,
    setMessagesOpen,
    setModQueueOpen,
    setModReports,
    setModSettingsOpen,
    setMyPostsList,
    setMyStats,
    setNewCommunityDesc,
    setNewCommunityName,
    setNewPost,
    setNotifLoading,
    setNotifications,
    setPollMode,
    setPollOptions,
    setPosting,
    setPosts,
    setProfileFollowersList,
    setProfileFollowingList,
    setProfileTab,
    setProgressOpen,
    setReplyText,
    setReplyTo,
    setResharing,
    setRootReplyText,
    setRulesDraft,
    setSearchCommunitiesList,
    setSearchQuery,
    setSearchResults,
    setSearchTab,
    setSearchUsersList,
    setShowNotifications,
    setSort,
    setSuggestedUsers,
    setTab,
    setThreadComments,
    setThreadPost,
    setTopWindow,
    setTrendingPostsList,
    setUnreadCount,
    setUploading,
    setWeekOpen,
    setWeekStats,
    showNotifications,
    showUploadError,
    sort,
    submitCreateCommunity,
    suggestedUsers,
    tab,
    targets,
    threadComments,
    threadPost,
    toggleCollapse,
    toggleFollowUser,
    toggleJoinCommunity,
    toggleSticky,
    topCommunities,
    topPost,
    topWindow,
    topics,
    trending,
    trendingPostsList,
    unreadCount,
    uploading,
    user,
    userId,
    vote,
    votePollNow,
    weekOpen,
    weekStats,
  };
}
