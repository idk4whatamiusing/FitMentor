import { useEffect, useState } from "react";
import { cn } from "@/utils/cn";

export function Avatar({
  url,
  name,
  className,
  textClassName,
}: {
  url?: string | null;
  name: string;
  className?: string;
  textClassName?: string;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [url]);

  const initials = (name?.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") ||
    "U");

  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-orange font-wordmark text-ink",
        className,
      )}
    >
      {url && !broken ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span className={textClassName}>{initials}</span>
      )}
    </span>
  );
}
