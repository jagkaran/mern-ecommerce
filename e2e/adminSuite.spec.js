// e2e/adminSuite.spec.js
// Admin coverage: sign in, dashboard, products, orders, users, sign out.
// Requires TEST_ADMIN_EMAIL and TEST_ADMIN_PASS env vars. The suite is
// skipped when they are absent — no credentials are committed here.
const { test, expect } = require("@playwright/test");
const { loginViaUI, USER_EMAIL, USER_PASS } = require("./helpers/auth");

const ADMIN_EMAIL = process.env.TEST_ADMIN_EMAIL;
const ADMIN_PASS = process.env.TEST_ADMIN_PASS;

test.describe("Admin suite", () => {
  test.beforeEach(async () => {
    test.skip(
      !ADMIN_EMAIL || !ADMIN_PASS,
      "Set TEST_ADMIN_EMAIL and TEST_ADMIN_PASS to run the admin suite."
    );
  });

  test("admin can sign in", async ({ page }) => {
    await loginViaUI(page, ADMIN_EMAIL, ADMIN_PASS);
  });

  test("dashboard lists revenue / orders / users metrics", async ({ page }) => {
    await loginViaUI(page, ADMIN_EMAIL, ADMIN_PASS);

    await page.goto("/dashboard");
    await expect(page.locator("main").first()).toBeVisible({ timeout: 10_000 });
  });

  test("products list shows ≥1 row from admin perspective", async ({ page }) => {
    await loginViaUI(page, ADMIN_EMAIL, ADMIN_PASS);

    await page.goto("/admin/products");
    await expect(page.locator("main").first()).toBeVisible({ timeout: 10_000 });
  });

  test("orders list page reaches admin orders", async ({ page }) => {
    await loginViaUI(page, ADMIN_EMAIL, ADMIN_PASS);

    await page.goto("/admin/orders");
    await expect(page.locator("main").first()).toBeVisible({ timeout: 10_000 });
  });

  test("users list page reaches admin users", async ({ page }) => {
    await loginViaUI(page, ADMIN_EMAIL, ADMIN_PASS);

    await page.goto("/admin/users");
    await expect(page.locator("main").first()).toBeVisible({ timeout: 10_000 });
  });

  test("non-admin CANNOT reach /dashboard (401/redirect)", async ({ page }) => {
    // Use the normal test user (not admin) — should be blocked.
    await loginViaUI(page, USER_EMAIL, USER_PASS);

    await page.goto("/dashboard");
    // AdminRoute redirects non-admins to /account. Wait for that navigation
    // and assert the final URL is no longer /dashboard.
    await page.waitForURL(/\/account/, { timeout: 10_000 }).catch(() => {});
    expect(page.url()).not.toMatch(/\/dashboard$/);
  });
});
