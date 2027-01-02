import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.addCookies([
    {
      name: "fitmentor_session",
      value: "test-token",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
});

test("onboarding enforces 18+ and explicit health-data consent", async ({ page }) => {
  await page.goto("/onboarding");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: /build.*week/i })).toBeVisible();
  const onboardingAxe = await new AxeBuilder({ page }).analyze();
  expect(onboardingAxe.violations).toEqual([]);
  await page.getByRole("button", { name: /Let's go/i }).click();

  await page.getByPlaceholder("Your name").fill("Test User");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { name: /Tell us about your body/i })).toBeVisible();
  await page.getByLabel("Age").fill("17");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toContainText("adults aged 18 or older");
  await expect(page.getByRole("heading", { name: /Tell us about your body/i })).toBeVisible();

  await page.getByLabel("Age").fill("30");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Lose fat/i }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Gym — full equipment/i }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Beginner — under 6 months/i }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(
    page.getByRole("heading", { name: /Anything we should work around/i }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Diabetes/i }).click();
  await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
  await page.getByLabel(/I consent to FitMentor storing/).check();
  await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByRole("button", { name: "01 Vegetarian" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /Start my first week/i }).click();
  await expect(page).toHaveURL(/\/home/);
  await page.waitForLoadState("networkidle");
  const homeAxe = await new AxeBuilder({ page }).analyze();
  expect(homeAxe.violations).toEqual([]);
});
