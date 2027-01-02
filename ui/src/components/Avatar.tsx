import { useEffect, useState } from "react";
import { cn } from "@/utils/cn";

export const AVATAR_COLORS: { key: string; label: string; hex: string }[] = [
  { key: "orange", label: "Orange", hex: "#F97316" },
  { key: "lime", label: "Lime", hex: "#A3E635" },
  { key: "sky", label: "Sky", hex: "#38BDF8" },
  { key: "violet", label: "Violet", hex: "#A78BFA" },
  { key: "rose", label: "Rose", hex: "#FB7185" },
  { key: "teal", label: "Teal", hex: "#2DD4BF" },
  { key: "sand", label: "Sand", hex: "#E7C46A" },
  { key: "ink", label: "Ink", hex: "#1C1917" },
];

export function avatarColorHex(color: string | null | undefined): string {
  return AVATAR_COLORS.find((c) => c.key === color)?.hex ?? AVATAR_COLORS[0].hex;
}

function fnvHash(text: string): number {
  let hash = 0xcbf29ce4;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministic geometric illustration (mirrors the API-side generator). */
export function GeneratedAvatarSvg({
  seed,
  color,
  name,
  className,
}: {
  seed?: string | null;
  color?: string | null;
  name: string;
  className?: string;
}) {
  const bg = avatarColorHex(color);
  const fg = color === "ink" ? "#FFF7ED" : "#1C1917";
  const variant = fnvHash(`${seed ?? ""}:${name}`) % 4;
  return (
    <svg
      viewBox="0 0 100 100"
      className={className}
      aria-hidden="true"
      preserveAspectRatio="xMidYMid slice"
    >
      <rect width="100" height="100" fill={bg} />
      {variant === 0 && (
        <>
          <circle cx="30" cy="34" r="16" fill={fg} opacity="0.85" />
          <circle cx="68" cy="66" r="22" fill={fg} opacity="0.55" />
          <circle cx="70" cy="28" r="7" fill={fg} opacity="0.8" />
        </>
      )}
      {variant === 1 && (
        <>
          <path d="M0 62 Q25 30 50 62 T100 62 V100 H0 Z" fill={fg} opacity="0.55" />
          <circle cx="50" cy="38" r="15" fill={fg} opacity="0.9" />
        </>
      )}
      {variant === 2 && (
        <>
          <rect x="14" y="14" width="30" height="30" rx="8" fill={fg} opacity="0.7" />
          <rect x="56" y="56" width="30" height="30" rx="15" fill={fg} opacity="0.5" />
          <circle cx="71" cy="29" r="9" fill={fg} opacity="0.85" />
        </>
      )}
      {variant === 3 && (
        <>
          <circle cx="50" cy="50" r="30" fill="none" stroke={fg} strokeWidth="9" opacity="0.75" />
          <circle cx="50" cy="50" r="11" fill={fg} opacity="0.9" />
        </>
      )}
    </svg>
  );
}

export function Avatar({
  url,
  name,
  className,
  textClassName,
  style,
  seed,
  color,
}: {
  url?: string | null;
  name: string;
  className?: string;
  textClassName?: string;
  style?: string | null;
  seed?: string | null;
  color?: string | null;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [url]);

  const initials =
    name
      ?.trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "U";

  if (url && !broken) {
    return (
      <span
        className={cn(
          "flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-orange font-wordmark text-white",
          className,
        )}
      >
        <img
          src={url}
          alt=""
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover"
        />
      </span>
    );
  }

  if (style === "illustration") {
    return (
      <span
        className={cn(
          "flex shrink-0 items-center justify-center overflow-hidden rounded-xl",
          className,
        )}
      >
        <GeneratedAvatarSvg seed={seed} color={color} name={name} className="h-full w-full" />
      </span>
    );
  }

  const colored = style === "initials" && color;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-orange font-wordmark text-white",
        className,
      )}
      style={colored ? { backgroundColor: avatarColorHex(color) } : undefined}
    >
      <span
        className={textClassName}
        style={colored && color === "ink" ? { color: "#FFF7ED" } : undefined}
      >
        {initials}
      </span>
    </span>
  );
}
