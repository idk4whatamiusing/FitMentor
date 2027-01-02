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
import { Avatar } from "@/components/Avatar";
import { ShareCardView } from "@/components/ShareCard";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/utils/cn";
import { formatKarma } from "./community-shared";
import type { useCommunityController } from "./useCommunityController";

export function CommunityAuthorDialog({
  controller,
}: {
  controller: ReturnType<typeof useCommunityController>;
}) {
  const {
    authorView,
    closeOverlays,
    loadProfileList,
    openAuthor,
    openDm,
    posts,
    profileFollowersList,
    profileFollowingList,
    profileTab,
    renderAccountRow,
    toggleFollowUser,
    userId,
  } = controller;
  return (
    <Dialog
      open={!!authorView}
      onOpenChange={(o) => {
        if (!o) closeOverlays();
      }}
    >
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
        {authorView ? (
          <div className="mt-4 rounded-2xl border border-border bg-background p-4">
            <div className="mt-3 flex items-center gap-3">
              <Avatar
                url={authorView.avatarUrl}
                name={authorView.name}
                className="h-11 w-11"
                textClassName="text-sm"
              />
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
                  {authorView.commentCount} {authorView.commentCount === 1 ? "comment" : "comments"}{" "}
                  ·{" "}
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
                    {" "}
                    ({formatKarma(authorView.postKarma)} post ·{" "}
                    {formatKarma(authorView.commentKarma)} comment)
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
              {authorView.userId !== userId && authorView.followedByMe && authorView.followsMe ? (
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
            {(profileTab === "following" ? profileFollowingList : profileFollowersList).length >
            0 ? (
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
  );
}

export function CommunityViewDialog({
  controller,
}: {
  controller: ReturnType<typeof useCommunityController>;
}) {
  const {
    closeOverlays,
    communityView,
    dismissReport,
    flairsDraft,
    loadModQueue,
    modQueueOpen,
    modRemove,
    modReports,
    modSettingsOpen,
    posts,
    postsListNode,
    rulesDraft,
    saveCommunitySettings,
    setFlairsDraft,
    setModQueueOpen,
    setModSettingsOpen,
    setRulesDraft,
    toggleJoinCommunity,
  } = controller;
  return (
    <Dialog
      open={!!communityView}
      onOpenChange={(o) => {
        if (!o) closeOverlays();
      }}
    >
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:rounded-[2rem]">
        {communityView ? (
          <div className="mt-4 rounded-2xl border border-border bg-background p-4">
            <div className="mt-3 flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-orange font-wordmark text-sm text-white">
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
                  {communityView.post_count} {communityView.post_count === 1 ? "post" : "posts"} ·
                  created by {communityView.creator_name || "User"}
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
                    <li
                      key={index}
                      className="flex gap-2 text-xs leading-relaxed text-muted-foreground"
                    >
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
                      <div
                        key={report.id}
                        className="rounded-xl border border-border bg-background p-3"
                      >
                        <p className="text-xs text-muted-foreground">
                          <span className="font-semibold text-foreground">
                            {report.author_name || "User"}
                          </span>
                          {" · "}
                          {report.reason}
                        </p>
                        <p className="mt-1 line-clamp-2 text-sm">
                          {report.post_text || "Media post"}
                        </p>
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
  );
}

export function CommunityThreadDialog({
  controller,
}: {
  controller: ReturnType<typeof useCommunityController>;
}) {
  const {
    addReply,
    closeThread,
    commentSort,
    communityNameFor,
    openAuthor,
    openCommunity,
    renderCommentNode,
    renderMedia,
    renderPoll,
    renderVoteBar,
    reshare,
    resharing,
    rootReplyText,
    setCommentSort,
    setRootReplyText,
    threadComments,
    threadPost,
    userId,
  } = controller;
  return (
    <Dialog
      open={!!threadPost}
      onOpenChange={(o) => {
        if (!o) closeThread();
      }}
    >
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
                  <Avatar
                    url={threadPost.avatarUrl}
                    name={threadPost.author}
                    className="h-9 w-9"
                    textClassName="text-[10px]"
                  />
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
                    {threadPost.authorKarma !== 0
                      ? ` · ${formatKarma(threadPost.authorKarma)} karma`
                      : ""}
                  </p>
                </div>
              </div>
              {threadPost.card ? <ShareCardView card={threadPost.card} className="mt-4" /> : null}
              {threadPost.text ? (
                <p className="mt-4 whitespace-pre-wrap break-words text-[15px] leading-relaxed">
                  {threadPost.text}
                </p>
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
              <span className="mr-1 text-xs font-semibold text-muted-foreground">
                Sort comments:
              </span>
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
  );
}
