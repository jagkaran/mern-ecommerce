// e2e/helpers/cartFlow.js
// Helpers to seed the Redux cart with at least one in-stock item.
// Required because the cart lives in client Redux (no backend persistence)
// and Shipping page redirects to /products when cart is empty.

const { ensureInStock } = require("./adminSeed");

async function pickInStockProductCard(page) {
  await page.goto("/products");
  const cards = page.locator('a[href*="/product/"]');
  await cards.first().waitFor({ timeout: 20_000 });
  const count = await cards.count();
  for (let i = 0; i < count; i++) {
    const card = cards.nth(i);
    const text = (await card.innerText()).toLowerCase();
    if (!text.includes("out of stock")) return card;
  }
  return null;
}

async function seedCartOnce(page) {
  // Ensure backend has stock before pick.
  try {
    await ensureInStock(3);
  } catch {
    /* tolerated */
  }
  const card = await pickInStockProductCard(page);
  if (!card) throw new Error("seedCartOnce: no in-stock product on /products");
  await card.click();
  await page.waitForURL(/\/product\//, { timeout: 15_000 });
  const addBtn = page.getByRole("button", { name: /add to cart/i }).first();
  await addBtn.waitFor({ timeout: 10_000 });
  // Bail if disabled (test-side OOS).
  const disabled = await addBtn.isDisabled().catch(() => false);
  if (disabled) throw new Error("seedCartOnce: PDP add-to-cart disabled");

  // Wait for the API call to complete by waiting for the response.
  // The addItemsToCart thunk fetches /api/v1/product/:id before dispatching.
  const responsePromise = page.waitForResponse(
    (resp) => resp.url().includes("/api/v1/product/") && resp.status() === 200
  );
  await addBtn.click();
  await responsePromise;

  // Wait for the toast to confirm the item was added to cart (Redux updated).
  await page
    .getByText(/added to cart/i)
    .first()
    .waitFor({ timeout: 10_000 });

  // Give localStorage time to persist.
  await page.waitForTimeout(500);
}

module.exports = { pickInStockProductCard, seedCartOnce };
