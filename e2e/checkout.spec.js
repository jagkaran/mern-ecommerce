const { test, expect } = require("@playwright/test");

test.describe("Shipping form", () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(60_000);
    // Navigate directly to checkout (storage state preserves auth + cart)
    await page.goto("/checkout");
    await page.waitForURL(/\/checkout$/, { timeout: 15_000 });
    // Global setup filled Contact step but React step state isn't persisted.
    // Click the stepper step to go to Shipping step. The StepIndicator steps
    // are role="listitem" (aria-label "Go to <Step>"), NOT role="button".
    await page.getByRole("listitem", { name: /go to shipping/i }).click();
    // Wait for shipping-specific field to appear.
    await page
      .getByLabel(/full name/i)
      .first()
      .waitFor({ timeout: 8000 });
  });

  test("form renders all required fields", async ({ page }) => {
    await expect(page.getByLabel(/full name/i).first()).toBeVisible({ timeout: 8000 });
    await expect(page.getByLabel(/address line 1/i)).toBeVisible();
    await expect(page.getByLabel(/^city/i)).toBeVisible();
    await expect(page.getByLabel(/^state/i)).toBeVisible();
    await expect(page.getByLabel(/phone/i)).toBeVisible();
    await expect(page.getByLabel(/zip/i).or(page.getByLabel(/postal/i))).toBeVisible();
    // Country is an MUI Select (role="combobox"). Accessible name is the
    // selected value ("United States"), not the label. Find combobox inside
    // the Shipping surface (aria-label="Shipping").
    const shippingSurface = page.locator('[aria-label="Shipping"]').first();
    await expect(shippingSurface.getByRole("combobox")).toBeVisible({ timeout: 10_000 });
  });

  test("phone field accepts input without erroring", async ({ page }) => {
    const phoneInput = page.getByLabel(/phone/i).first();
    await phoneInput.fill("abcde");
    await expect(phoneInput).toHaveValue("abcde");
  });

  test("valid form allows proceeding to next step", async ({ page }) => {
    await page.getByLabel(/full name/i).fill("John Doe");
    await page.getByLabel(/address line 1/i).fill("123 Main Street, Apt 4");
    await page.getByLabel(/^city/i).fill("Berlin");
    await page.getByLabel(/^state/i).fill("BE");
    await page.getByLabel(/phone/i).fill("9876543210");
    const zipInput = page
      .getByLabel(/zip/i)
      .or(page.getByLabel(/postal/i))
      .first();
    await zipInput.fill("10115");
    // Country is an MUI Select combobox. Accessible name is the selected
    // value ("United States"), not the label. Find combobox inside the
    // Shipping surface (aria-label="Shipping").
    const shippingSurface = page.locator('[aria-label="Shipping"]').first();
    const countrySelect = shippingSurface.getByRole("combobox");
    await countrySelect.click();
    await page
      .getByRole("option", { name: /canada|germany|united kingdom|india|france/i })
      .first()
      .click();
    // Checkout is single-page; jump to Payment via the stepper step
    // (role="listitem", not role="button").
    await page.getByRole("listitem", { name: /go to payment/i }).click();
    await expect(page.locator("iframe[name^='__privateStripeFrame']").first()).toBeVisible({
      timeout: 10_000,
    });
  });
});
