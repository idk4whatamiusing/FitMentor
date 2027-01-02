import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  LANDING_STRUCTURED_DATA,
  OG_IMAGE_URL,
  SITE_URL,
  absoluteUrl,
  pageHead,
} from "../src/utils/seo.ts";

test("absoluteUrl resolves paths against the production origin", () => {
  assert.equal(absoluteUrl("/privacy"), `${SITE_URL}/privacy`);
  assert.equal(absoluteUrl("terms"), `${SITE_URL}/terms`);
  assert.equal(absoluteUrl("https://example.test/a"), "https://example.test/a");
});

test("indexable pages declare canonical, Open Graph, Twitter and robots metadata", () => {
  const head = pageHead({
    title: "Privacy Policy — FitMentor",
    description: "How FitMentor handles data.",
    path: "/privacy",
  });
  const byKey = (key) =>
    Object.fromEntries(
      head.meta
        .filter((entry) => "name" in entry || "property" in entry)
        .map((entry) => [entry.name ?? entry.property, entry.content]),
    );
  const meta = byKey();
  assert.equal(meta["description"], "How FitMentor handles data.");
  assert.equal(meta["robots"], "index, follow");
  assert.equal(meta["og:title"], "Privacy Policy — FitMentor");
  assert.equal(meta["og:url"], `${SITE_URL}/privacy`);
  assert.equal(meta["og:image"], OG_IMAGE_URL);
  assert.equal(meta["twitter:card"], "summary_large_image");
  assert.deepEqual(head.links, [{ rel: "canonical", href: `${SITE_URL}/privacy` }]);
});

test("noindex pages omit a canonical URL unless requested", () => {
  const head = pageHead({
    title: "Sign in — FitMentor",
    path: "/signin",
    noindex: true,
  });
  const robots = head.meta.find((entry) => entry.name === "robots");
  assert.equal(robots?.content, "noindex, nofollow");
  assert.equal(head.links[0].rel, "canonical");
  const bare = pageHead({ title: "Callback", noindex: true });
  assert.deepEqual(bare.links, []);
});

test("structured data is emitted as JSON-LD descriptors", () => {
  const head = pageHead({
    title: "FitMentor",
    path: "/",
    structuredData: LANDING_STRUCTURED_DATA,
  });
  const ld = head.scripts.find((entry) => entry.type === "application/ld+json");
  assert.equal(JSON.parse(ld.children)["@type"], "WebApplication");
});

test("robots.txt and sitemap.xml point at the production public routes", () => {
  const robots = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8");
  assert.match(robots, /User-agent: \*/);
  assert.match(robots, new RegExp(`Sitemap: ${SITE_URL.replaceAll(".", "\\.")}/sitemap\\.xml`));
  assert.match(robots, /Disallow: \/home/);

  const sitemap = readFileSync(new URL("../public/sitemap.xml", import.meta.url), "utf8");
  for (const path of ["/", "/privacy", "/terms"]) {
    assert.ok(sitemap.includes(`<loc>${SITE_URL}${path}</loc>`), `missing ${path}`);
  }
  assert.ok(!sitemap.includes("/signin"));
  assert.ok(!sitemap.includes("/home"));
});

test("static Open Graph image ships in public assets", () => {
  const image = new URL("../public/og-image.jpg", import.meta.url);
  assert.ok(existsSync(image));
  assert.ok(readFileSync(image).byteLength > 10_000);
});
