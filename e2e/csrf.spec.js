const { test, expect } = require("@playwright/test");

// CSRF double-submit enforcement (csrf-csrf v4).
// Backend enforces X-CSRF-Token header === signed x-csrf-token cookie on all
// mutations. Tokens are HMAC-bound to the session id (req.cookies.token JWT
// once logged in, req.ip before), so a token issued before login goes stale
// after login binds the session to the JWT — this is exactly why reviewSeed
// re-fetches the token after login.
const BACKEND = "http://localhost:10000";

async function getCsrfToken(page) {
  const res = await page.request.fetch(`${BACKEND}/api/v1/csrf-token`, { method: "GET" });
  expect(res.status()).toBe(200);
  return (await res.json()).csrfToken;
}

test.describe("CSRF double-submit enforcement", () => {
  const email = process.env.TEST_USER_EMAIL || "user@test.com";
  const pass = process.env.TEST_USER_PASS || "User@1234";
  const loginBody = JSON.stringify({ email, password: pass });

  test("rejects mutation without X-CSRF-Token header", async ({ page }) => {
    const res = await page.request.fetch(`${BACKEND}/api/v1/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: loginBody,
    });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.message).toMatch(/invalid csrf token/i);
  });

  test("lets a valid X-CSRF-Token pass the CSRF gate on login", async ({ page }) => {
    const csrfToken = await getCsrfToken(page); // sets x-csrf-token cookie
    const res = await page.request.fetch(`${BACKEND}/api/v1/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: loginBody,
    });
    // CSRF gate passed — status is NOT 403 (login may be 200/302/400 depending
    // on auth state; we only assert the CSRF middleware didn't block it).
    expect(res.status()).not.toBe(403);
  });
});
