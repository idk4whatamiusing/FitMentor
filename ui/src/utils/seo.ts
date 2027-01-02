/**
 * Shared SEO metadata helpers for public routes.
 *
 * The production origin is fixed here so canonical URLs, Open Graph tags and
 * the sitemap agree regardless of which hostname serves a preview build.
 */
export const SITE_URL = "https://app.fitmentor.gt.tc";
export const SITE_NAME = "FitMentor";
export const DEFAULT_TITLE = "FitMentor — Train like you mean it";
export const DEFAULT_DESCRIPTION =
  "Transform your body with personalized workouts, meals from your own kitchen, and an AI coach that keeps you consistent — anywhere in the world.";
export const OG_IMAGE_PATH = "/og-image.jpg";
export const OG_IMAGE_URL = `${SITE_URL}${OG_IMAGE_PATH}`;

export function absoluteUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

type HeadMeta =
  | { title: string }
  | { name: string; content: string }
  | { property: string; content: string }
  | { "script:ld+json": Record<string, unknown> };

type HeadLink = { rel: string; href: string };

export interface PageHeadInput {
  title: string;
  description?: string;
  /** Canonical path. Omit for pages that should not declare a canonical URL. */
  path?: string;
  image?: string;
  type?: "website" | "article";
  noindex?: boolean;
  /** JSON-LD structured data object(s) for rich results. */
  structuredData?: Record<string, unknown> | Record<string, unknown>[];
}

export function pageHead({
  title,
  description = DEFAULT_DESCRIPTION,
  path,
  image = OG_IMAGE_URL,
  type = "website",
  noindex = false,
  structuredData,
}: PageHeadInput): { meta: any[]; links: HeadLink[] } {
  const canonical = path ? absoluteUrl(path) : undefined;
  const meta: HeadMeta[] = [
    { title },
    { name: "description", content: description },
    { name: "robots", content: noindex ? "noindex, nofollow" : "index, follow" },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:type", content: type },
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:locale", content: "en_US" },
    { property: "og:image", content: image },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    {
      property: "og:image:alt",
      content: "Athlete training with battle ropes on FitMentor",
    },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
  ];
  if (canonical) {
    meta.push({ property: "og:url", content: canonical });
  }
  if (structuredData) {
    const items = Array.isArray(structuredData) ? structuredData : [structuredData];
    for (const item of items) meta.push({ "script:ld+json": item });
  }
  const links: HeadLink[] = canonical ? [{ rel: "canonical", href: canonical }] : [];
  return { meta, links };
}

export const LANDING_STRUCTURED_DATA: Record<string, unknown> = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: SITE_NAME,
  url: SITE_URL,
  description: DEFAULT_DESCRIPTION,
  applicationCategory: "HealthApplication",
  operatingSystem: "Web, Android, iOS",
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "INR",
    description: "Free plan available; paid plans start at ₹99/month.",
  },
  publisher: {
    "@type": "Organization",
    name: SITE_NAME,
    logo: `${SITE_URL}/icons/icon-512.png`,
  },
};
