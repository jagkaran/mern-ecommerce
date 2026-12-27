const mongoose = require("mongoose");

/**
 * UnfulfilledPayment — tracks a Stripe payment that succeeded but for which
 * no Order was ever created (customer closed browser between confirmCardPayment
 * and POST /order/new). Provides a recovery path so the customer can complete
 * the order later instead of losing their payment.
 *
 * Schema:
 *  - paymentIntentId: Stripe PaymentIntent id (unique, indexed)
 *  - amount: cents settled by Stripe
 *  - currency: settlement currency
 *  - customerEmail: email from Stripe charge billing details (nullable — guests)
 *  - cartItems: [{ product: ObjectId, quantity: number }] — snapshot of what
 *    was being bought, stored as PaymentIntent metadata at /payment/process time
 *  - fulfilledAt: null until recovery order is created
 *  - orderId: set to the recovered Order _id once fulfilled
 *  - createdAt: when the record was created
 */

const unfulfilledPaymentSchema = new mongoose.Schema(
  {
    paymentIntentId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    currency: {
      type: String,
      required: true,
      default: "usd",
    },
    customerEmail: {
      type: String,
      default: null,
    },
    cartItems: [
      {
        product: {
          type: mongoose.Schema.ObjectId,
          ref: "Product",
          required: true,
        },
        quantity: {
          type: Number,
          required: true,
        },
      },
    ],
    fulfilledAt: {
      type: Date,
      default: null,
    },
    orderId: {
      type: mongoose.Schema.ObjectId,
      ref: "Order",
      default: null,
    },
  },
  { timestamps: { createdAt: "createdAt", updatedAt: false } }
);

// Index for cleanup of abandoned (unfulfilled, old) records
unfulfilledPaymentSchema.index({ createdAt: 1 });
// Sparse index for finding only unfulfilled records quickly
unfulfilledPaymentSchema.index({ fulfilledAt: 1 }, { sparse: true });

module.exports = mongoose.model("UnfulfilledPayment", unfulfilledPaymentSchema);
