"use strict";
/**
 * Unfulfilled payment recovery tests.
 *
 * Covers:
 *  - Webhook payment_intent.succeeded with no order → creates UnfulfilledPayment record
 *  - POST /payment/recover — happy path creates order from unfulfilled payment
 *  - POST /payment/recover — missing fields → 400
 *  - POST /payment/recover — no unfulfilled payment → 404
 *  - recordSucceededPayment idempotency
 *  - fulfill already-fulfilled → 409
 *
 * Stripe is mocked globally via backend/__tests__/setup.js.
 * mongodb-memory-server provisions an in-memory MongoDB via globalSetup.
 */

const request = require("supertest");
const app = require("../app");
const User = require("../models/userModel");
const Product = require("../models/productModel");
const UnfulfilledPayment = require("../models/unfulfilledPaymentModel");
const Order = require("../models/orderModel");
const unfulfilledPaymentService = require("../services/unfulfilledPaymentService");

const ts = Date.now();
let userCookie = null;
let testProduct = null;

beforeAll(async () => {
  const user = await User.create({
    name: "Recovery User",
    email: `recovery_${ts}@example.com`,
    password: "Rec@12345",
    profilePic: { public_id: "rv", url: "http://example.com/rv.jpg" },
  });

  const r1 = await request(app)
    .post("/api/v1/login")
    .send({ email: user.email, password: "Rec@12345" });
  if (r1.headers["set-cookie"]) {
    userCookie = r1.headers["set-cookie"][0];
  }

  testProduct = await Product.create({
    name: "Recovery Product",
    description: "desc",
    price: 200,
    category: "Test",
    stock: 10,
    images: [{ public_id: "rp", url: "http://example.com/rp.jpg" }],
    createdBy: user._id,
  });
});

describe("unfulfilledPaymentService", () => {
  it("recordSucceededPayment creates a record from a payment intent", async () => {
    const paymentIntent = {
      id: "pi_record_test",
      amount: 74000,
      currency: "usd",
      receipt_email: "recovery@example.com",
      metadata: {
        cartItems: JSON.stringify([{ product: testProduct._id.toString(), quantity: 1 }]),
      },
      charges: { data: [{ billing_details: { email: "recovery@example.com" } }] },
    };

    const record = await unfulfilledPaymentService.recordSucceededPayment(paymentIntent);
    expect(record.paymentIntentId).toBe("pi_record_test");
    expect(record.amount).toBe(74000);
    expect(record.customerEmail).toBe("recovery@example.com");
    expect(record.cartItems.length).toBe(1);
    expect(record.fulfilledAt).toBeNull();
  });

  it("recordSucceededPayment is idempotent", async () => {
    const paymentIntent = {
      id: "pi_record_test",
      amount: 74000,
      currency: "usd",
      receipt_email: "recovery@example.com",
      metadata: { cartItems: "[]" },
      charges: { data: [] },
    };

    const record2 = await unfulfilledPaymentService.recordSucceededPayment(paymentIntent);
    expect(record2._id.toString()).toBe(
      await UnfulfilledPayment.findOne({ paymentIntentId: "pi_record_test" }).then((r) =>
        r._id.toString()
      )
    );
  });

  it("recordSucceededPayment with missing metadata creates empty cartItems", async () => {
    const paymentIntent = {
      id: "pi_no_metadata",
      amount: 1000,
      currency: "usd",
      metadata: {},
      charges: { data: [] },
    };

    const record = await unfulfilledPaymentService.recordSucceededPayment(paymentIntent);
    expect(record.cartItems).toEqual([]);
    expect(record.customerEmail).toBeNull();
  });
});

describe("POST /api/v1/payment/recover — recovery endpoint", () => {
  const recoverUrl = "/api/v1/payment/recover";

  it("400 without shippingInfo", async () => {
    const res = await request(app)
      .post(recoverUrl)
      .set("Cookie", userCookie)
      .send({ paymentIntentId: "pi_xyz" });
    expect(res.status).toBe(400);
  });

  it("400 without paymentIntentId", async () => {
    const res = await request(app)
      .post(recoverUrl)
      .set("Cookie", userCookie)
      .send({
        shippingInfo: {
          address: "1 Main St",
          city: "C",
          state: "S",
          country: "US",
          zip: "12345",
          phone: "555",
        },
      });
    expect(res.status).toBe(400);
  });

  it("404 when no unfulfilled payment exists for the intent", async () => {
    const res = await request(app)
      .post(recoverUrl)
      .set("Cookie", userCookie)
      .send({
        shippingInfo: {
          address: "1 Main St",
          city: "C",
          state: "S",
          country: "US",
          zip: "12345",
          phone: "555",
        },
        paymentIntentId: "pi_nonexistent",
      });
    expect(res.status).toBe(404);
  });

  it("happy path — creates order from unfulfilled payment, marks fulfilled", async () => {
    // Create an unfulfilled payment record first
    const paymentIntent = {
      id: "pi_recover_happy",
      amount: 74000,
      currency: "usd",
      receipt_email: `recovery_${ts}@example.com`,
      metadata: {
        cartItems: JSON.stringify([{ product: testProduct._id.toString(), quantity: 1 }]),
      },
      charges: { data: [{ billing_details: { email: `recovery_${ts}@example.com` } }] },
    };
    await unfulfilledPaymentService.recordSucceededPayment(paymentIntent);

    const shippingInfo = {
      address: "1 Recovery Way",
      city: "Recville",
      state: "RC",
      country: "Recland",
      zip: "00000",
      phone: "0000000000",
    };

    const res = await request(app)
      .post(recoverUrl)
      .set("Cookie", userCookie)
      .send({ shippingInfo, paymentIntentId: "pi_recover_happy" });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.recovered).toBe(true);
    expect(res.body.order.paymentInfo.id).toBe("pi_recover_happy");
    expect(res.body.order.paymentInfo.status).toBe("succeeded");
    expect(res.body.order.paidAt).toBeDefined();

    // Verify the unfulfilled payment record is marked fulfilled
    const record = await UnfulfilledPayment.findOne({
      paymentIntentId: "pi_recover_happy",
    });
    expect(record.fulfilledAt).not.toBeNull();
    expect(record.orderId.toString()).toBe(res.body.order._id.toString());

    // Verify stock was deducted
    const product = await Product.findById(testProduct._id);
    expect(product.stock).toBe(9);
  });

  it("409 when attempting to fulfill an already-fulfilled payment", async () => {
    // Create another unfulfilled payment, fulfill it, then try again
    const paymentIntent = {
      id: "pi_recover_dup",
      amount: 5000,
      currency: "usd",
      receipt_email: `recovery_${ts}@example.com`,
      metadata: {
        cartItems: JSON.stringify([{ product: testProduct._id.toString(), quantity: 1 }]),
      },
      charges: { data: [{ billing_details: { email: `recovery_${ts}@example.com` } }] },
    };
    await unfulfilledPaymentService.recordSucceededPayment(paymentIntent);

    const shippingInfo = {
      address: "2 Recovery Way",
      city: "Recville",
      state: "RC",
      country: "Recland",
      zip: "00000",
      phone: "0000000000",
    };

    // First fulfillment should succeed
    const res1 = await request(app)
      .post(recoverUrl)
      .set("Cookie", userCookie)
      .send({ shippingInfo, paymentIntentId: "pi_recover_dup" });
    expect(res1.status).toBe(201);

    // Second fulfillment should fail with 409
    const res2 = await request(app)
      .post(recoverUrl)
      .set("Cookie", userCookie)
      .send({ shippingInfo, paymentIntentId: "pi_recover_dup" });
    expect(res2.status).toBe(409);
  });

  it("payment_intent.succeeded webhook creates UnfulfilledPayment when no order exists", async () => {
    const stripeInstance = require("stripe")();
    const processEnvSecret = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";

    try {
      stripeInstance.webhooks.constructEvent.mockImplementation((rawBody) =>
        JSON.parse(rawBody.toString())
      );

      const res = await request(app)
        .post("/api/v1/payment/webhook")
        .set("stripe-signature", "t=1700000000,v1=valid")
        .set("Content-Type", "application/json")
        .send(
          JSON.stringify({
            id: "evt_webhook_recover",
            type: "payment_intent.succeeded",
            data: {
              object: {
                id: "pi_webhook_recover",
                amount: 74000,
                currency: "usd",
                receipt_email: `recovery_${ts}@example.com`,
                metadata: {
                  cartItems: JSON.stringify([{ product: testProduct._id.toString(), quantity: 2 }]),
                },
                charges: {
                  data: [{ billing_details: { email: `recovery_${ts}@example.com` } }],
                },
              },
            },
          })
        );

      expect(res.status).toBe(200);
      expect(res.body.received).toBe(true);

      const record = await UnfulfilledPayment.findOne({
        paymentIntentId: "pi_webhook_recover",
      });
      expect(record).not.toBeNull();
      expect(record.amount).toBe(74000);
      expect(record.cartItems.length).toBe(1);
      expect(record.cartItems[0].quantity).toBe(2);
      expect(record.fulfilledAt).toBeNull();
    } finally {
      process.env.STRIPE_WEBHOOK_SECRET = processEnvSecret;
    }
  });
});
