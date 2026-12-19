// e2e/search.spec.js
// Search flow: Header Search icon opens fullscreen overlay → fill input + submit →
// /products/:keyword results grid renders with at least one product card.

const { test, expect } = require("@playwright/test");

test.describe("Search flow", () => {
  test("/search renders headline + empty search form", async ({ page }) => {
    await page.goto("/search");
    await expect(page.locator("main").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByPlaceholder(/search a product/i)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("heading", { name: /look through the shelves/i })).toBeVisible();
  });

  test("Header search icon opens search overlay", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("main").first()).toBeVisible({ timeout: 10_000 });
    // Header exposes search as an IconButton with aria-label="Search"
    const searchBtn = page.getByRole("button", { name: /^search$/i }).first();
    await expect(searchBtn).toBeVisible({ timeout: 10_000 });
    await searchBtn.click();
    // Overlay is a fullscreen MUI Dialog — select by role (MUI Dialog aria-label
    // doesn't always propagate to accessible name in fullscreen mode).
    const overlay = page.getByRole("dialog");
    await expect(overlay).toBeVisible({ timeout: 5000 });
  });

  test("submitting a query from overlay navigates to /products/:keyword and renders results", async ({
    page,
  }) => {
    await page.goto("/");
    const searchBtn = page.getByRole("button", { name: /^search$/i }).first();
    await searchBtn.click();
    const overlay = page.getByRole("dialog");
    await expect(overlay).toBeVisible({ timeout: 5000 });

    // Fill search input (debounced 250ms)
    const input = overlay.getByPlaceholder(/search the collection/i);
    await expect(input).toBeVisible({ timeout: 5000 });
    await input.fill("a");
    await page.waitForTimeout(800); // wait for debounced fetch

    // Submit via Enter
    await input.press("Enter");

    await page.waitForURL(/\/products\//, { timeout: 10_000 });
    await expect(page.locator('a[href*="/product/"]').first()).toBeVisible({ timeout: 10_000 });
  });
});
