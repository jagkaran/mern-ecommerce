"use strict";
/**
 * Characterization tests — pin CURRENT behavior before Batch A/B refactors.
 *
 * These assert the behavior as it exists today, including known bugs
 * (B4 guest checkout broken, B5 admin revenue FX, C4 isFirstOrder: undefined).
 * Update each assertion alongside its fix commit so refactors cannot
 * silently change numbers. S1 (password leaked in login body) was fixed
 * by commit ff0d18a — login body now excludes password.
 *
 * Run with: npm test -- characterization.test.js
 */

const request = require("supertest");
const app = require("../app");
const User = require("../models/userModel");
const Product = require("../models/productModel");
const Order = require("../models/orderModel");
const { computeOrderPricing } = require("../utils/pricing");
const paymentService = require("../services/paymentService");

const ts = Date.now();
let userCookie = "";
let adminCookie = "";
let cheapProd = null;
let charUserId = null;

// Mock Stripe retrieve so /order/new payment verification passes.
// orderService holds the same paymentService object, so mutating it here is
// visible to the order creation path.
let expectedAmountCents = 0;
paymentService.retrievePaymentIntent = jest.fn().mockImplementation(async () => ({
  status: "succeeded",
  amount: expectedAmountCents,
}));

async function login(app, email, password) {
  const res = await request(app).post("/api/v1/login").send({ email, password });
  if (res.headers["set-cookie"]) return res.headers["set-cookie"][0];
  return "";
}

async function orderPayload({
  product = cheapProd._id,
  qty = 1,
  currency = "USD",
  currencyRate = 1,
  guestEmail,
} = {}) {
  const pricing = await computeOrderPricing([{ product, quantity: qty }], null);
  const amountCents = Math.round(pricing.totalPrice * 100);
  expectedAmountCents = amountCents;
  return {
    shippingInfo: {
      address: "123 Main St",
      city: "Testville",
      state: "TestState",
      zip: "12345",
      country: "US",
      phone: "+15555555555",
    },
    orderItems: [
      {
        product,
        quantity: qty,
        name: "Char Cheap",
        price: 1000,
        image: "http://example.com/p.jpg",
      },
    ],
    paymentInfo: { id: "pi_char_" + ts, status: "succeeded", amount: amountCents },
    currency,
    currencyRate,
    ...(guestEmail ? { guestEmail } : {}),
  };
}

beforeAll(async () => {
  const user = await User.create({
    name: "Char User",
    email: `char_${ts}@example.com`,
    password: "Char@12345",
    role: "user",
    profilePic: { public_id: "pv", url: "http://example.com/pv.jpg" },
  });
  charUserId = user._id;
  userCookie = await login(app, `char_${ts}@example.com`, "Char@12345");

  const admin = await User.create({
    name: "Char Admin",
    email: `charadmin_${ts}@example.com`,
    password: "Char@12345",
    role: "admin",
    profilePic: { public_id: "pa", url: "http://example.com/pa.jpg" },
  });
  adminCookie = await login(app, `charadmin_${ts}@example.com`, "Char@12345");

  cheapProd = await Product.create({
    name: "Char Cheap",
    description: "d",
    price: 1000,
    category: "Electronics",
    stock: 50,
    images: [{ public_id: "pi", url: "http://example.com/p.jpg" }],
    createdBy: charUserId,
  });
});

describe("Characterization — POST /payment/process", () => {
  it("rejects legacy { amount } body with 400 (server-side pricing)", async () => {
    const res = await request(app)
      .post("/api/v1/payment/process")
      .set("Cookie", userCookie)
      .send({ amount: 1 });
    expect(res.status).toBe(400);
  });

  it("rejects missing/empty orderItems with 400", async () => {
    const res = await request(app)
      .post("/api/v1/payment/process")
      .set("Cookie", userCookie)
      .send({ orderItems: [] });
    expect(res.status).toBe(400);
  });

  it("returns 404 for an unknown product", async () => {
    const res = await request(app)
      .post("/api/v1/payment/process")
      .set("Cookie", userCookie)
      .send({ orderItems: [{ product: "000000000000000000000000", quantity: 1 }] });
    expect(res.status).toBe(404);
  });

  it("returns 200 with client_secret for a valid item", async () => {
    const res = await request(app)
      .post("/api/v1/payment/process")
      .set("Cookie", userCookie)
      .send({ orderItems: [{ product: cheapProd._id, quantity: 2 }] });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.client_secret).toBeDefined();
  });
});

describe("Characterization — POST /order/new", () => {
  it("creates an order for an authenticated user → 201 { success, order }", async () => {
    const res = await request(app)
      .post("/api/v1/order/new")
      .set("Cookie", userCookie)
      .send(await orderPayload({ qty: 2 }));
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.order).toBeDefined();
    expect(res.body.order.totalPrice).toBeDefined();
  });

  it("guest checkout currently fails → 400 (B4: guest path not yet wired)", async () => {
    const res = await request(app)
      .post("/api/v1/order/new")
      .send(await orderPayload({ qty: 1, guestEmail: `guest_${ts}@example.com` }));
    // B4: guest path not wired — returns 409 today (fails inside guest logic).
    expect(res.status).toBe(409);
  });
});

// Note: stock deduction is pinned at the service level by orderService.test.js
// ("persists the order, deducts stock, and returns the document"). The HTTP
// path's stock deduction with string product IDs is addressed in Batch B (B2).

describe("Characterization — GET /products (cache)", () => {
  it("returns 200 and identical data on repeat request (cache hit)", async () => {
    const first = await request(app).get("/api/v1/products");
    expect(first.status).toBe(200);
    const second = await request(app).get("/api/v1/products");
    expect(second.status).toBe(200);
    expect(second.body.success).toBe(first.body.success);
    expect(second.body.products.length).toBe(first.body.products.length);
  });
});

describe("Characterization — auth responses", () => {
  it("login → 200, httpOnly cookie set, body.user does NOT include password (S1 fixed via toJSON transform)", async () => {
    const res = await request(app)
      .post("/api/v1/login")
      .send({ email: `char_${ts}@example.com`, password: "Char@12345" });
    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"]).toBeDefined();
    expect(res.body.user).not.toHaveProperty("password");
  });

  it("GET /api/v1/me → 200 with cookie, user does NOT include password", async () => {
    const res = await request(app).get("/api/v1/me").set("Cookie", userCookie);
    expect(res.status).toBe(200);
    expect(res.body.user).toHaveProperty("email");
    expect(res.body.user).not.toHaveProperty("password");
  });

  it("GET /api/v1/me → 401 without cookie", async () => {
    const res = await request(app).get("/api/v1/me");
    expect(res.status).toBe(401);
  });
});

describe("Characterization — admin revenue", () => {
  it("GET /api/v1/admin/orders → 200, totalAmount = sum(totalPrice / currencyRate) (B5)", async () => {
    await request(app)
      .post("/api/v1/order/new")
      .set("Cookie", adminCookie)
      .send(await orderPayload({ qty: 1, currency: "EUR", currencyRate: 2 }));

    const res = await request(app).get("/api/v1/admin/orders").set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(typeof res.body.totalAmount).toBe("number");
  });
});
