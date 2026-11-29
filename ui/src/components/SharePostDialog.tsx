import { useEffect, useId, useState } from "react";
import { Loader, Send } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { ShareCardView } from "@/components/ShareCard";
import type { CommunityPost, ShareCard } from "@/utils/community";

const CAPTION_LIMIT = 2000;

export function SharePostDialog({
  open,
  onOpenChange,
  card,
  caption,
  weightKg,
  onShared,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: ShareCard;
  caption: string;
  /** When provided, the user can opt in to showing this weight. Off by default. */
  weightKg?: number;
  onShared?: (post: CommunityPost) => void;
}) {
  const [text, setText] = useState(caption);
  const [includeWeight, setIncludeWeight] = useState(false);
  const [posting, setPosting] = useState(false);
  const weightId = useId();

  useEffect(() => {
    if (!open) return;
    setText(caption);
    setIncludeWeight(false);
  }, [open, caption]);

  const preview: ShareCard =
    includeWeight && weightKg
      ? {
          ...card,
          stats: [...(card.stats ?? []), { label: "Weight", value: `${weightKg} kg` }].slice(0, 6),
        }
      : card;

  const share = async () => {
    setPosting(true);
    try {
      const { community } = await import("@/utils/community");
      const result = await community.createPost(text.trim(), [], preview);
      toast.success("Shared to community");
      onOpenChange(false);
      onShared?.(result.createPost);
    } catch {
      toast.error("Could not share. Try again.");
    } finally {
      setPosting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-[2rem] p-5 sm:p-6">
        <DialogHeader>
          <DialogTitle className="pr-10 text-left text-xl">Share to community</DialogTitle>
          <DialogDescription className="text-left">
            This is exactly what others will see. Nothing is posted until you confirm.
          </DialogDescription>
        </DialogHeader>

        <ShareCardView card={preview} />

        <div>
          <label
            htmlFor="share-caption"
            className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground"
          >
            Caption
          </label>
          <textarea
            id="share-caption"
            value={text}
            onChange={(event) => setText(event.target.value.slice(0, CAPTION_LIMIT))}
            rows={3}
            placeholder="Say something about this…"
            className="mt-2 w-full resize-none rounded-2xl border border-border bg-background px-4 py-3 text-sm leading-relaxed outline-none focus:border-foreground/30"
          />
          <div className="mt-1 flex justify-end">
            <span className="text-[10px] tabular-nums text-muted-foreground">
              {text.length}/{CAPTION_LIMIT}
            </span>
          </div>
        </div>

        {weightKg ? (
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-border px-4 py-3">
            <div>
              <label htmlFor={weightId} className="text-sm font-semibold">
                Include weight
              </label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Off by default. Only the number in the preview is shared.
              </p>
            </div>
            <Switch id={weightId} checked={includeWeight} onCheckedChange={setIncludeWeight} />
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3 pt-1">
          <DialogClose asChild>
            <button
              type="button"
              className="h-11 rounded-full px-4 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground"
            >
              Cancel
            </button>
          </DialogClose>
          <button
            type="button"
            onClick={share}
            disabled={posting}
            className="inline-flex h-11 items-center gap-2 rounded-full bg-foreground px-5 text-sm font-semibold text-background transition-opacity disabled:opacity-40"
          >
            {posting ? <Loader className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {posting ? "Sharing…" : "Share"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
