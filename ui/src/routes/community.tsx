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

import { useCommunityController } from "@/components/community/useCommunityController";
import { formatKarma } from "@/components/community/community-shared";
import {
  CommunityAuthorDialog,
  CommunityThreadDialog,
  CommunityViewDialog,
} from "@/components/community/CommunityEntityDialogs";
import {
  CommunityComposeDialog,
  CommunityCueDialog,
  CommunityDmDialog,
  CommunityLeaderboardDialog,
  CommunityMessagesDialog,
  CommunityNotificationsDialog,
  CommunityProgressDialog,
  CommunityWeekDialog,
} from "@/components/community/CommunityDialogs";

export const Route = createFileRoute("/community")({
  head: () => ({ meta: [{ title: "Community — FitMentor" }] }),
  component: CommunityPage,
});

function CommunityPage() {
  const controller = useCommunityController();
  const {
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
  } = controller;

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
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange px-1 text-[9px] font-bold text-white">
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
                <Avatar
                  url={profile?.avatarUrl}
                  name={displayName}
                  className="h-10 w-10"
                  textClassName="text-xs"
                />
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
                <button
                  type="button"
                  className="flex h-11 w-full min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border px-2 text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors hover:border-foreground/30 hover:text-foreground"
                >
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
                <button
                  type="button"
                  className="flex h-11 w-full min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border px-2 text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors hover:border-foreground/30 hover:text-foreground"
                >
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
            <CommunityNotificationsDialog
              showNotifications={showNotifications}
              setShowNotifications={setShowNotifications}
              loadNotifications={loadNotifications}
              unreadCount={unreadCount}
              markAllRead={markAllRead}
              notifLoading={notifLoading}
              notifications={notifications}
            />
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
                              setAttachments((prev) =>
                                prev.filter((entry) => entry.key !== item.key),
                              )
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
                      disabled={
                        posting || uploading || (!newPost.trim() && attachments.length === 0)
                      }
                      className="inline-flex items-center gap-2 rounded-full bg-foreground py-1.5 pl-4 pr-2 text-xs font-semibold text-background disabled:opacity-40"
                    >
                      {posting ? <Loader className="h-3.5 w-3.5 animate-spin" /> : "Post"}
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-orange text-white">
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
                  <section
                    className="mt-4 rounded-2xl border border-border bg-background p-4"
                    aria-label="People results"
                  >
                    {searchUsersList.length > 0 ? (
                      <div className="space-y-1">{searchUsersList.map(renderAccountRow)}</div>
                    ) : (
                      <p className="py-6 text-center text-sm text-muted-foreground">
                        No people match "{searchQuery}".
                      </p>
                    )}
                  </section>
                ) : null}
                {searchTab === "communities" ? (
                  <section
                    className="mt-4 rounded-2xl border border-border bg-background p-4"
                    aria-label="Community results"
                  >
                    {searchCommunitiesList.length > 0 ? (
                      <div className="space-y-1">
                        {searchCommunitiesList.map((c) => (
                          <div
                            key={c.id}
                            className="flex items-center gap-2.5 rounded-xl px-2 py-2 hover:bg-secondary"
                          >
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-white">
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
                                {c.member_count} {c.member_count === 1 ? "member" : "members"}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void toggleJoinCommunity(c.id);
                              }}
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
                      <p className="py-6 text-center text-sm text-muted-foreground">
                        No communities match "{searchQuery}".
                      </p>
                    )}
                  </section>
                ) : null}
              </>
            ) : null}

            <CommunityDmDialog
              dmPartner={dmPartner}
              setDmPartner={setDmPartner}
              tab={tab}
              dmMessages={dmMessages}
              userId={userId}
              dmLocked={dmLocked}
              dmInput={dmInput}
              setDmInput={setDmInput}
              dmSending={dmSending}
              sendDm={sendDm}
            />
            <CommunityAuthorDialog controller={controller} />
            <CommunityViewDialog controller={controller} />
            <CommunityLeaderboardDialog
              lbDialogOpen={lbDialogOpen}
              setLbDialogOpen={setLbDialogOpen}
              lbLoading={lbLoading}
              lbRows={lbRows}
              lbError={lbError}
              loadLeaderboard={loadLeaderboard}
              openAuthor={openAuthor}
              lbMyRank={lbMyRank}
              lbMyStreak={lbMyStreak}
            />
            <CommunityMessagesDialog
              messagesOpen={messagesOpen}
              setMessagesOpen={setMessagesOpen}
              dmConversations={dmConversations}
              setDmPartner={setDmPartner}
              dmError={dmError}
              loadDmConversations={loadDmConversations}
              selectTab={selectTab}
            />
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
              <section
                className="mt-4 rounded-2xl border border-border bg-background p-4"
                aria-label="Explore topics"
              >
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
              <section
                className="mt-4 rounded-2xl border border-border bg-background p-4"
                aria-label="People to check out"
              >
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
              <section
                className="mt-4 rounded-2xl border border-border bg-background p-4"
                aria-label="Communities"
              >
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
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange font-wordmark text-[10px] text-white">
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
                            {c.week_post_count} {c.week_post_count === 1 ? "post" : "posts"} this
                            week
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void toggleJoinCommunity(c.id);
                          }}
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
                  <p className="mt-2 text-sm text-muted-foreground">
                    No communities yet — create the first one above.
                  </p>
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

            {!threadPost &&
            !isSearching &&
            !panelActive &&
            !authorView &&
            (tab === "feed" || !!communityView) ? (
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
            <CommunityThreadDialog controller={controller} />
            {!authorView && !communityView && tab !== "leaderboard" && tab !== "messages"
              ? postsListNode
              : null}
          </section>

          <aside className="hidden lg:block">
            <div className="sticky top-6 space-y-4">{rightRailBody}</div>
          </aside>
        </div>
      </div>

      <CommunityProgressDialog
        progressOpen={progressOpen}
        setProgressOpen={setProgressOpen}
        myStats={myStats}
        profile={profile}
        targets={targets}
        weekStats={weekStats}
        selectTab={selectTab}
      />
      <CommunityWeekDialog weekOpen={weekOpen} setWeekOpen={setWeekOpen} weekStats={weekStats} />
      <CommunityComposeDialog
        composeOpen={composeOpen}
        setComposeOpen={setComposeOpen}
        composerCommunity={composerCommunity}
        setComposerCommunity={setComposerCommunity}
        composerFlair={composerFlair}
        setComposerFlair={setComposerFlair}
        communities={communities}
        newPost={newPost}
        setNewPost={setNewPost}
        pollMode={pollMode}
        setPollMode={setPollMode}
        pollOptions={pollOptions}
        setPollOptions={setPollOptions}
        attachments={attachments}
        attachFiles={attachFiles}
        posting={posting}
        addPost={addPost}
      />
      <CommunityCueDialog cueOpen={cueOpen} setCueOpen={setCueOpen} exerciseCue={exerciseCue} />
    </MobileShell>
  );
}
