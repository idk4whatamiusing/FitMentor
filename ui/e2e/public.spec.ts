import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

async function expectNoA11yViolations(page: import("@playwright/test").Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(
    results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.target.join(" ")),
    })),
  ).toEqual([]);
}

test("landing page exposes complete SEO metadata and structured data", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/FitMentor/);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://app.fitmentor.gt.tc/",
  );
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /.+/);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /index, follow/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    /og-image\.jpg$/,
  );
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );
  const jsonLd = await page.locator('script[type="application/ld+json"]').first().textContent();
  expect(() => JSON.parse(jsonLd ?? "")).not.toThrow();
});

test("skip link is the first keyboard stop and targets the main landmark", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toHaveAttribute("href", "#main-content");
  await expect(page.locator("main#main-content")).toHaveCount(1);
});

test("legal pages expose canonical metadata and noindex auth pages stay out of search", async ({
  page,
}) => {
  await page.goto("/privacy");
  await expect(page).toHaveTitle(/Privacy Policy/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://app.fitmentor.gt.tc/privacy",
  );

  await page.goto("/terms");
  await expect(page).toHaveTitle(/Terms of Service/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://app.fitmentor.gt.tc/terms",
  );

  for (const path of ["/signin", "/signup", "/auth/reset", "/auth/verify"]) {
    await page.goto(path);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex, nofollow",
    );
  }
});

test("legal pages publish the current privacy, health, and AI wording", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByText("We do not sell your personal information")).toBeVisible();
  await expect(
    page.getByText(/retained.*90 days|expire after 90 days|90 days/i).first(),
  ).toBeVisible();
  await expect(page.locator('a[href="mailto:privacy@fitmentor.gt.tc"]').first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Age limit" })).toBeVisible();

  await page.goto("/terms");
  await expect(page.getByText(/not a medical provider/i)).toBeVisible();
  await expect(page.getByText(/emergency services/i).first()).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "AI-generated content and automated tools" }),
  ).toBeVisible();
});

test("sign-up requires the adult and terms confirmation", async ({ page }) => {
  await page.goto("/signup");
  const confirmation = page.locator("label", { hasText: "18 or older" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole("checkbox")).not.toBeChecked();
});

test("unknown routes render the custom not-found page", async ({ page }) => {
  const response = await page.goto("/definitely-not-a-real-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Lost rep." })).toBeVisible();
});

test("sign-in form fields are labelled and the password toggle is accessible", async ({ page }) => {
  await page.goto("/signin");
  await expect(page.getByRole("heading", { name: /Back to the work/i })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  const toggle = page.getByRole("button", { name: "Show password" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(page.getByRole("button", { name: "Hide password" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("password reset form validates empty submissions with an associated alert", async ({
  page,
}) => {
  await page.goto("/auth/reset");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Enter the email you signed up with.");
  await expect(page.getByLabel("Email")).toHaveAttribute("aria-describedby", "reset-error");
});

test("same-origin server functions pass CSRF middleware", async ({ page }) => {
  await page.goto("/auth/reset");
  await page.waitForLoadState("networkidle");
  const postStatuses: number[] = [];
  page.on("response", (response) => {
    if (response.request().method() === "POST") postStatuses.push(response.status());
  });
  await page.getByLabel("Email").fill("nobody@example.test");
  await page.getByRole("button", { name: "Email me a reset link" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(postStatuses.length).toBeGreaterThan(0);
  expect(postStatuses).not.toContain(403);
});

const axeRoutes = ["/", "/privacy", "/terms", "/signin", "/signup", "/auth/reset", "/auth/verify"];

for (const route of axeRoutes) {
  test(`axe scan: ${route}`, async ({ page }) => {
    await expectNoA11yViolations(page, route);
  });
}
