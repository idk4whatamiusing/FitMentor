import { useRef, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { cn } from "@/utils/cn";
import type { CommunityMedia, CommunityPost, PollData, ShareCard } from "@/utils/community";

interface HoverProfile {
  avatar_url?: string | null;
  account_kind?: string | null;
  follower_count?: number;
  following_count?: number;
  followed_by_me?: boolean;
  post_count?: number;
  comment_count?: number;
  karma?: number;
}

export const hoverProfileCache = new Map<string, HoverProfile>();

/** X-style desktop hover card for authors (pointer:fine only). */
export function HoverProfile({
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
  const [data, setData] = useState<HoverProfile | null>(
    () => hoverProfileCache.get(userId) ?? null,
  );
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
            <Avatar
              url={data?.avatar_url ?? null}
              name={name}
              className="h-11 w-11"
              textClassName="text-sm"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{name}</p>
              <p className="text-[11px] text-muted-foreground">
                {data?.account_kind && data.account_kind !== "real"
                  ? `${data.account_kind} account · `
                  : ""}
                {data
                  ? `${data.follower_count ?? 0} followers · ${data.following_count ?? 0} following`
                  : "Loading…"}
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

export type PollView = {
  question: string;
  options: string[];
  counts: number[];
  totalVotes: number;
  myChoice: number;
};

export type CommunityPostView = {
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

export type ThreadNode = CommunityPostView & { children: ThreadNode[]; depth: number };

export function formatKarma(value: number): string {
  const abs = Math.abs(value);
  if (abs < 1000) return String(value);
  const scaled = value / 1000;
  return `${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}k`;
}

export function toPollView(poll?: PollData): PollView | null {
  if (!poll || !Array.isArray(poll.options)) return null;
  return {
    question: poll.question ?? "",
    options: poll.options,
    counts: poll.options.map((_, i) => poll.counts?.[i] ?? 0),
    totalVotes: poll.total_votes ?? poll.counts?.reduce((a, b) => a + b, 0) ?? 0,
    myChoice: poll.my_choice ?? -1,
  };
}

export type Tab = "feed" | "following" | "explore" | "mine" | "liked" | "leaderboard" | "messages";
export type ExploreSection = "popular" | "media" | "topics" | "people" | "communities";

export function toCommunityView(p: CommunityPost): CommunityPostView {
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

export function toThreadNode(p: CommunityPost): ThreadNode {
  return {
    ...toCommunityView(p),
    children: (p.children ?? []).map(toThreadNode),
    depth: p.depth ?? 1,
  };
}

export function applyVoteLocal(p: CommunityPostView, direction: number): CommunityPostView {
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

export function mapThreadNodes(
  nodes: ThreadNode[],
  fn: (p: CommunityPostView) => CommunityPostView,
): ThreadNode[] {
  return nodes.map((node) => ({
    ...fn(node),
    children: mapThreadNodes(node.children, fn),
    depth: node.depth,
  }));
}
