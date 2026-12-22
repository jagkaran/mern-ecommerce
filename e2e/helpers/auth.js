const { expect } = require("@playwright/test");

// Default to the real admin account so we're not pounding the test@stubble
// admin (which gets rate-limited at 20/15min). Falls back to TEST_ADMIN_*
// for hermetic CI envs.
const ADMIN_EMAIL =
  process.env.E2E_ADMIN_EMAIL ||
  process.env.TEST_PROD_ADMIN_EMAIL ||
  process.env.TEST_ADMIN_EMAIL ||
  "admin@test.com";
const ADMIN_PASS =
  process.env.E2E_ADMIN_PASS ||
  process.env.TEST_PROD_ADMIN_PASS ||
  process.env.TEST_ADMIN_PASS ||
  "Admin@1234";

const USER_EMAIL = process.env.TEST_USER_EMAIL || "user@test.com";
const USER_PASS = process.env.TEST_USER_PASS || "User@1234";

// storageState (saved by globalSetup) seeds every page with a pre-existing
// user session, which silently short-circuits /signin. Drop it so the next
// login actually happens as the requested user.
async function signOut(page) {
  await page
    .context()
    .clearCookies()
    .catch(() => {});
  await page
    .evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    })
    .catch(() => {});
}

async function loginViaUI(page, email, password) {
  await signOut(page);
  await page.goto("/signin");
  const emailField = page.getByLabel(/email/i);
  await expect(emailField).toBeVisible({ timeout: 5_000 });
  await emailField.fill(email);
  const passwordInput = page.locator("#login-password");
  await expect(passwordInput).toBeVisible({ timeout: 5_000 });
  await passwordInput.fill(password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.includes("/signin"), { timeout: 20_000 });
}

async function loginAsAdmin(page) {
  return loginViaUI(page, ADMIN_EMAIL, ADMIN_PASS);
}

async function loginAsUser(page) {
  return loginViaUI(page, USER_EMAIL, USER_PASS);
}

module.exports = {
  loginViaUI,
  loginAsAdmin,
  loginAsUser,
  signOut,
  ADMIN_EMAIL,
  ADMIN_PASS,
  USER_EMAIL,
  USER_PASS,
};
