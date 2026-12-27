"use strict";

const crypto = require("crypto");
const ErrorHandler = require("../utils/errorHandler");
const logger = require("../utils/logger");
const paymentService = require("../services/paymentService");
const Order = require("../models/orderModel");
const UnfulfilledPayment = require("../models/unfulfilledPaymentModel");
const { computeOrderPricing } = require("../utils/pricing");
const { withTransactionAndRetry } = require("../utils/transaction");
const Product = require("../models/productModel");

/**
 * UnfulfilledPaymentService — lifecycle management for payments that succeeded
 * on Stripe but never resulted in an Order.
 */

/**
 * Record a succeeded payment intent that has no matching Order.
 * Idempotent: returns existing record if one already exists.
 * @param {object} paymentIntent - Stripe PaymentIntent object from webhook
 * @returns {Promise<object>} UnfulfilledPayment document
 */
async function recordSucceededPayment(paymentIntent) {
  const existing = await UnfulfilledPayment.findOne({
    paymentIntentId: paymentIntent.id,
  });
  if (existing) {
    return existing;
  }

  let cartItems = [];
  try {
    const raw = paymentIntent.metadata && paymentIntent.metadata.cartItems;
    if (raw) {
      cartItems = JSON.parse(raw);
    }
  } catch (_e) {
    logger.warn(`Failed to parse cartItems metadata for payment ${paymentIntent.id}`);
    cartItems = [];
  }

  let customerEmail = null;
  if (paymentIntent.receipt_email) {
    customerEmail = paymentIntent.receipt_email;
  } else if (
    paymentIntent.charges &&
    paymentIntent.charges.data &&
    paymentIntent.charges.data[0] &&
    paymentIntent.charges.data[0].billing_details
  ) {
    customerEmail = paymentIntent.charges.data[0].billing_details.email || null;
  }

  return UnfulfilledPayment.create({
    paymentIntentId: paymentIntent.id,
    amount: paymentIntent.amount,
    currency: paymentIntent.currency || "usd",
    customerEmail,
    cartItems,
  });
}

/**
 * Find an unfulfilled payment by Stripe PaymentIntent id.
 * @param {string} paymentIntentId
 * @returns {Promise<object|null>}
 */
async function findByPaymentIntentId(paymentIntentId) {
  return UnfulfilledPayment.findOne({ paymentIntentId }).lean();
}

/**
 * Check whether a payment intent has already been fulfilled (order created).
 * @param {string} paymentIntentId
 * @returns {Promise<boolean>}
 */
async function isFulfilled(paymentIntentId) {
  const record = await UnfulfilledPayment.findOne({
    paymentIntentId,
    fulfilledAt: { $ne: null },
  });
  return !!record;
}

/**
 * Fulfill an unfulfilled payment: verify on Stripe, compute pricing,
 * create order with stock deduction in a transaction, mark record fulfilled.
 * @param {string} paymentIntentId
 * @param {object} opts
 * @param {object} opts.shippingInfo - customer shipping info
 * @param {object|null} opts.userId - authenticated user id (nullable for guests)
 * @param {string|null} opts.guestEmail - guest email (used when no userId)
 * @returns {Promise<{order: object, unfulfilledPayment: object}>}
 */
async function fulfill(paymentIntentId, { shippingInfo, userId, guestEmail }) {
  const record = await UnfulfilledPayment.findOne({ paymentIntentId });
  if (!record) {
    throw new ErrorHandler("No unfulfilled payment found", 404);
  }
  if (record.fulfilledAt) {
    throw new ErrorHandler("Already fulfilled", 409);
  }

  // Re-verify payment on Stripe — never trust the webhook alone
  let intent;
  try {
    intent = await paymentService.retrievePaymentIntent(paymentIntentId);
  } catch (_e) {
    throw new ErrorHandler("Invalid PaymentIntent ID", 402);
  }
  if (intent.status !== "succeeded") {
    throw new ErrorHandler("Payment not completed", 402);
  }

  // Build orderItems from stored cart items
  const orderItems = record.cartItems.map((item) => ({
    product: item.product,
    quantity: item.quantity,
  }));

  // Server-side pricing (authoritative — never trust stored amounts).
  // pricing.validatedItems carries real product documents ({ product: <doc>, quantity }).
  const pricing = await computeOrderPricing(orderItems, null);

  return withTransactionAndRetry(async (session) => {
    // Create order — validatedItems carry real product docs, not raw id strings.
    const newOrder = await Order.create(
      [
        {
          shippingInfo,
          orderItems: pricing.validatedItems.map((item) => ({
            name: item.product.name,
            price: item.product.price,
            quantity: item.quantity,
            image: item.product.image || item.product.images?.[0]?.url || "",
            product: item.product._id,
          })),
          paymentInfo: {
            id: paymentIntentId,
            status: "succeeded",
          },
          itemPrice: pricing.itemPrice,
          taxPrice: pricing.taxPrice,
          shippingPrice: pricing.shippingPrice,
          discount: pricing.discount,
          totalPrice: pricing.totalPrice,
          currency: record.currency === "usd" ? "USD" : record.currency.toUpperCase(),
          currencyRate: 1,
          paidAt: Date.now(),
          ...(userId ? { user: userId } : {}),
          ...(guestEmail ? { guestEmail } : {}),
        },
      ],
      { session }
    );

    // Deduct stock atomically — validatedItems already hold the fetched product docs.
    // The $gte guard makes this atomic inside the transaction (TOCTOU-safe).
    for (const item of pricing.validatedItems) {
      const result = await Product.findOneAndUpdate(
        { _id: item.product._id, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity } },
        { session, returnDocument: "after", runValidators: true }
      );
      if (!result) {
        throw new ErrorHandler(`Insufficient stock for product: ${item.product.name}`, 400);
      }
    }

    const orderDoc = newOrder[0];

    // Guest path: attach claim token
    if (!userId) {
      const claimToken = crypto
        .createHash("sha256")
        .update(Math.random().toString(36).substring(2) + Date.now().toString())
        .digest("hex");
      orderDoc.guestEmail = guestEmail;
      orderDoc.claimTokenHash = crypto.createHash("sha256").update(claimToken).digest("hex");
      await orderDoc.save({ session });
    }

    // Mark the unfulfilled payment record as fulfilled
    record.fulfilledAt = new Date();
    record.orderId = orderDoc._id;
    await record.save({ session });

    return { order: orderDoc, unfulfilledPayment: record };
  });
}

/**
 * Delete abandoned unfulfilled payments (never recovered, old).
 * @param {number} olderThanMs - records older than this are deleted
 * @returns {Promise<object>} MongoDB delete result
 */
async function cleanupAbandoned(olderThanMs) {
  const cutoff = new Date(Date.now() - olderThanMs);
  return UnfulfilledPayment.deleteMany({
    fulfilledAt: null,
    createdAt: { $lt: cutoff },
  });
}

module.exports = {
  recordSucceededPayment,
  findByPaymentIntentId,
  fulfill,
  isFulfilled,
  cleanupAbandoned,
};
