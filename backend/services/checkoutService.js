const ErrorHandler = require("../utils/errorHandler");
const Order = require("../models/orderModel");
const Product = require("../models/productModel");
const couponService = require("./couponService");
const { computeOrderPricing } = require("../utils/pricing");
const logger = require("../utils/logger");

/**
 * Quote the total for a basket of order items, computed server-side from
 * authoritative DB prices. The client can never choose its own amount.
 *
 * Mirrors the pricing logic previously inline in
 * paymentController.processPayment so /payment/process and /order/new can
 * share one source of truth.
 *
 * Security:
 *  - Product prices and stock come from the DB, never from the request.
 *  - Legacy `{ amount }` bodies are rejected by the route before this is
 *    called; quote() only accepts { orderItems }.
 *
 * @param {Array<{product: string, quantity: number}>} orderItems
 * @param {object} [options]
 * @param {string} [options.couponCode] - optional coupon to evaluate
 * @param {string|object|null} [options.userId] - current user, for coupon eligibility
 * @returns {Promise<{
 *   lineItems: Array<{product: object, quantity: number}>,
 *   subtotal: number,
 *   itemCount: number,
 *   categories: string[],
 *   coupon: {code: string, discountType: string, discountValue: number} | null,
 *   couponReason: string,
 *   shippingPrice: number,
 *   taxPrice: number,
 *   discount: number,
 *   totalPrice: number,
 *   amountInCents: number
 * }>}
 */
async function quote(orderItems, options = {}) {
  const { couponCode, userId = null } = options;

  if (!Array.isArray(orderItems) || orderItems.length === 0) {
    throw new ErrorHandler("orderItems is required", 400);
  }

  const products = await Product.find({
    _id: { $in: orderItems.map((i) => i.product) },
  })
    .select("price category")
    .lean();
  const productMap = new Map(products.map((p) => [p._id.toString(), p]));

  let subtotal = 0;
  let itemCount = 0;
  const categories = new Set();
  for (const item of orderItems) {
    const product = productMap.get(String(item.product));
    if (!product) {
      throw new ErrorHandler(`Product not found: ${item.product}`, 404);
    }
    const qty = Number(item.quantity) || 0;
    subtotal += product.price * qty;
    itemCount += qty;
    if (product.category) categories.add(product.category);
  }

  let coupon = null;
  let couponReason = "(none)";
  if (couponCode) {
    // Mirror order creation's first-order computation so /payment/process and
    // /order/new agree on first-order coupon eligibility before any
    // PaymentIntent is minted (B7).
    let isFirstOrder = true;
    if (userId) {
      const priorOrderCount = await Order.countDocuments({
        user: userId,
        paidAt: { $exists: true },
      });
      isFirstOrder = priorOrderCount === 0;
    }

    try {
      const verdict = await couponService.evaluateForCart(couponCode, {
        subtotal,
        itemCount,
        categories: [...categories],
        productIds: orderItems.map((i) => String(i.product)),
        user: userId,
        isFirstOrder,
      });
      if (verdict.valid) {
        coupon = {
          code: verdict.coupon.code,
          discountType: verdict.coupon.discountType,
          discountValue: verdict.coupon.discountValue,
        };
        couponReason = `${verdict.code} valid`;
      } else {
        couponReason = `${verdict.code} invalid: ${verdict.reason}`;
      }
    } catch (e) {
      couponReason = `error: ${e.message}`;
    }
  }

  const pricing = await computeOrderPricing(orderItems, coupon);

  logger.info(
    `Checkout quote: amount=${Math.round(pricing.totalPrice * 100)} cents, coupon=${couponReason}, items=${orderItems.length}`
  );

  return {
    lineItems: pricing.validatedItems,
    subtotal: pricing.itemPrice,
    itemCount: pricing.itemCount,
    categories: [...categories],
    coupon,
    couponReason,
    shippingPrice: pricing.shippingPrice,
    taxPrice: pricing.taxPrice,
    discount: pricing.discount,
    totalPrice: pricing.totalPrice,
    amountInCents: Math.round(pricing.totalPrice * 100),
  };
}

module.exports = { quote };
