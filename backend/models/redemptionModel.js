const mongoose = require("mongoose");

// Standalone Redemption collection (C6b). Redemptions were previously embedded
// in Coupon.redemptions; they now live in their own collection so each
// redemption is a first-class document with its own index and lifecycle.
const redemptionSchema = new mongoose.Schema(
  {
    coupon: {
      type: mongoose.Schema.ObjectId,
      ref: "Coupon",
      required: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.ObjectId,
      ref: "User",
      default: null,
    },
    email: {
      type: String,
      default: null,
      lowercase: true,
      trim: true,
    },
    orderId: {
      type: mongoose.Schema.ObjectId,
      ref: "Order",
      required: true,
    },
    discountAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    at: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

// Index for analytics queries: all redemptions for a coupon, sorted by time.
redemptionSchema.index({ coupon: 1, at: -1 });

module.exports = mongoose.model("Redemption", redemptionSchema);
