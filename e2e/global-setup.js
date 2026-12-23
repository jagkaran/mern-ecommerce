const { chromium } = require("@playwright/test");
const { loginAsUser } = require("./helpers/auth");
const { seedCartOnce } = require("./helpers/cartFlow");
const fs = require("fs");
const path = require("path");

const STORAGE_STATE = path.join(__dirname, ".auth/user.json");

async function globalSetup(config) {
  const BASE_URL = config.use?.baseURL || process.env.BASE_URL || "http://localhost:3000";
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: BASE_URL });
  const page = await context.newPage();

  console.log("[global-setup] Logging in as user...");
  await loginAsUser(page);
  await page.waitForURL((url) => !url.pathname.includes("/signin"), { timeout: 20_000 });

  console.log("[global-setup] Seeding cart...");
  await seedCartOnce(page).catch((e) =>
    console.warn("[global-setup] cart seed failed:", e.message)
  );

  // Close mini-cart if it opened after add-to-cart (PDP opens it).
  const closeMiniCart = page.getByRole("button", { name: /close cart drawer/i });
  if (await closeMiniCart.isVisible().catch(() => false)) {
    await closeMiniCart.click();
  }

  console.log("[global-setup] Navigating to checkout...");
  const headerCartBtn = page.getByLabel("Cart").first();
  await headerCartBtn.waitFor({ timeout: 10_000 });
  await headerCartBtn.click();

  const viewBagLink = page.getByRole("link", { name: /view bag/i }).first();
  await viewBagLink.waitFor({ timeout: 10_000 });
  await viewBagLink.click();
  await page.waitForURL(/\/cart$/, { timeout: 10_000 });

  const checkoutLink = page.getByRole("link", { name: /continue to checkout/i }).first();
  await checkoutLink.waitFor({ timeout: 10_000 });
  await checkoutLink.click();
  await page.waitForURL(/\/checkout$/, { timeout: 15_000 });

  const emailInput = page.getByLabel(/email/i).first();
  await emailInput.waitFor({ timeout: 8000 });
  await emailInput.fill("e2e-user@test.com");

  await page.getByRole("listitem", { name: /go to shipping/i }).click();
  await page
    .getByLabel(/full name/i)
    .first()
    .waitFor({ timeout: 8000 });

  // Save storage state (cookies, localStorage) for reuse in tests
  console.log("[global-setup] Saving storage state...");
  await context.storageState({ path: STORAGE_STATE });
  await page.close();
  await browser.close();

  console.log("[global-setup] Done!");
}

module.exports = globalSetup;
