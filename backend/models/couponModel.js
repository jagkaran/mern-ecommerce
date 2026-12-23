// models/couponModel.js
// Engine-backed promotion. Lives in its own collection so admins can manage
// offers without redeploys. The service layer (couponService.js) wraps this
// model in atomic transactions; the engine (couponEngine.js) does the pure
// rules math.
//
// Redemptions now live in a standalone Redemption collection (C6b) rather than
// an embedded array, so each redemption is a first-class document with its own
// index and lifecycle.

const mongoose = require("mongoose");

const tierSchema = new mongoose.Schema(
  {
    minQty: { type: Number, required: true, min: 1 },
    percent: { type: Number, required: true, min: 0, max: 100 },
  },
  { _id: false }
);

const bogoSchema = new mongoose.Schema(
  {
    buyQty: { type: Number, required: true, min: 1 },
    getQty: { type: Number, required: true, min: 1 },
    getPercent: { type: Number, required: true, min: 0, max: 100 },
  },
  { _id: false }
);

const eligibilitySchema = new mongoose.Schema(
  {
    minSubtotal: { type: Number, default: null, min: 0 },
    minItems: { type: Number, default: null, min: 1 },
    firstOrderOnly: { type: Boolean, default: false },
    allowedCategories: { type: [String], default: [] },
    allowedProducts: { type: [mongoose.Schema.Types.ObjectId], default: [], ref: "Product" },
    usageLimitPerUser: { type: Number, default: null, min: 1 },
  },
  { _id: false }
);

const couponSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
      match: /^[A-Z0-9_-]{3,32}$/,
    },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: "", maxlength: 280 },

    discountType: {
      type: String,
      required: true,
      enum: ["percentage", "flat", "freeShipping", "tiered", "bogo"],
    },
    discountValue: { type: Number, default: null, min: 0 },
    tiers: { type: [tierSchema], default: [] },
    bogoConfig: { type: bogoSchema, default: null },

    eligibility: { type: eligibilitySchema, default: () => ({}) },

    // Global caps. `usedCount` is incremented atomically by couponService
    // during order creation; never trust client-supplied values.
    usageLimit: { type: Number, default: null, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },

    // Validity window. Both optional; engine treats missing as "always".
    startAt: { type: Date, default: null },
    endAt: { type: Date, default: null },

    active: { type: Boolean, default: true, index: true },
    stackPolicy: { type: String, enum: ["best", "first", "none", "allow"], default: "best" },

    // Per-coupon redemption log is now in the standalone Redemption collection.
    // Kept off this schema intentionally — no embedded array.

    createdBy: { type: mongoose.Schema.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

// Compound index for the "what's available now?" query used by /available
// and /best-deal — avoids a collection scan once we have many coupons.
couponSchema.index({ active: 1, startAt: 1, endAt: 1 });

// Strip server-only fields when sending to the client.
couponSchema.methods.toClientJSON = function toClientJSON() {
  return this.toObject({ versionKey: false });
};

module.exports = mongoose.model("Coupon", couponSchema);
