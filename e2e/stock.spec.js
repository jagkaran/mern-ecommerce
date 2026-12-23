// e2e/stock.spec.js
// Coverage gap: /api/v1/order/new must reject an order whose quantity exceeds
// available stock with 400 "Insufficient stock for product: ...".
// The stock guard runs before Stripe payment verification, so a rejected
// order never touches Stripe — no test-mode payment needed in this spec.
//
// Driven through raw HTTP calls (cookie jar managed manually) mirroring
// e2e/helpers/adminSeed.js, so it works both with the auto-started webServer
// and with E2E_NO_WEBSERVER=1 against an already-running backend.

const { test, expect } = require("@playwright/test");
const http = require("http");

const PORT = parseInt(process.env.BACKEND_PORT || "10000", 10);
const USER_EMAIL = process.env.TEST_USER_EMAIL || "user@test.com";
const USER_PASS = process.env.TEST_USER_PASS || "User@1234";

function rawReq(opts, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ ...opts, hostname: "localhost", port: PORT }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString();
        let data;
        try {
          data = JSON.parse(raw);
        } catch {
          data = raw;
        }
        resolve({ status: res.statusCode, data, cookies: res.headers["set-cookie"] || [] });
      });
    });
    req.on("error", reject);
    if (body) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

function setCookie(jar, cookies) {
  for (const c of cookies) {
    const first = c.split(";")[0];
    const name = first.split("=")[0];
    const idx = jar.findIndex((j) => j.startsWith(`${name}=`));
    if (idx >= 0) jar[idx] = first;
    else jar.push(first);
  }
  return jar;
}

function authHeaders(jar, extra = {}) {
  return {
    "Content-Type": "application/json",
    Cookie: jar.join("; "),
    ...extra,
  };
}

test.describe("Insufficient stock guard", () => {
  let jar;
  let productId;
  let stock;
  let product;

  test.beforeAll(async () => {
    jar = [];

    // CSRF token + login as a regular user (mirrors a real checkout session).
    let res = await rawReq({ path: "/api/v1/csrf-token", method: "GET" });
    setCookie(jar, res.cookies);
    res = await rawReq(
      {
        path: "/api/v1/login",
        method: "POST",
        headers: authHeaders(jar, { "X-CSRF-Token": res.data?.csrfToken }),
      },
      { email: USER_EMAIL, password: USER_PASS }
    );
    expect(res.status, `login status: ${res.status}`).toBe(200);
    setCookie(jar, res.cookies);

    // Pick any catalog product and note its authoritative stock.
    res = await rawReq({
      path: "/api/v1/products?page=1&limit=1",
      method: "GET",
      headers: authHeaders(jar),
    });
    expect(res.status, `products status: ${res.status}`).toBe(200);
    product = res.data?.products?.[0];
    expect(product, "expected at least one product in DB").toBeTruthy();
    productId = product._id;
    stock = product.stock ?? 0;
    expect(stock).toBeGreaterThan(0, "chosen product must have stock for this test");
  });

  test("order with quantity above stock is rejected 400 before payment", async () => {
    // Fresh CSRF for the mutation.
    const res = await rawReq({
      path: "/api/v1/csrf-token",
      method: "GET",
      headers: authHeaders(jar),
    });
    setCookie(jar, res.cookies);

    const orderRes = await rawReq(
      {
        path: "/api/v1/order/new",
        method: "POST",
        headers: authHeaders(jar, { "X-CSRF-Token": res.data?.csrfToken }),
      },
      {
        shippingInfo: {
          address: "123 Test Street",
          city: "Testville",
          state: "TS",
          country: "Testland",
          zip: "12345",
          phone: "555000000",
        },
        orderItems: [
          {
            product: productId,
            name: product.name,
            price: product.price,
            image: "https://example.com/img.png",
            quantity: stock + 1,
          },
        ],
        paymentInfo: { id: "pi_test_stock_guard", status: "succeeded" },
      }
    );

    expect(orderRes.status).toBe(400);
    expect(orderRes.data.message).toContain("Insufficient stock");
    expect(orderRes.data.message).toContain("product");
  });

  test("order at exactly available stock passes the stock guard", async () => {
    // Fresh CSRF for the mutation.
    const res = await rawReq({
      path: "/api/v1/csrf-token",
      method: "GET",
      headers: authHeaders(jar),
    });
    setCookie(jar, res.cookies);

    const orderRes = await rawReq(
      {
        path: "/api/v1/order/new",
        method: "POST",
        headers: authHeaders(jar, { "X-CSRF-Token": res.data?.csrfToken }),
      },
      {
        shippingInfo: {
          address: "123 Test Street",
          city: "Testville",
          state: "TS",
          country: "Testland",
          zip: "12345",
          phone: "555000000",
        },
        orderItems: [
          {
            product: productId,
            name: product.name,
            price: product.price,
            image: "https://example.com/img.png",
            quantity: stock,
          },
        ],
        paymentInfo: { id: "pi_test_stock_guard", status: "succeeded" },
      }
    );

    // Quantity is valid, so validation passes and the request reaches Stripe
    // verification, which rejects our fake PaymentIntent — proving the stock
    // guard itself did NOT fire.
    expect(orderRes.status).toBe(402);
    expect(orderRes.data.message).not.toContain("Insufficient stock");
  });
});
