const crypto = require("crypto");
const Order = require("../models/orderModel");
const Product = require("../models/productModel");
const User = require("../models/userModel");
const ErrorHandler = require("../utils/errorHandler");
const logger = require("../utils/logger");
const { withTransactionAndRetry } = require("../utils/transaction");
const { computeOrderPricing } = require("../utils/pricing");
const couponService = require("./couponService");
const paymentService = require("./paymentService");
const emailService = require("./emailService");
const { mintClaimToken } = require("./claimService");

// Hard cap on line items per order: stops runaway payloads from blocking
// the event loop and bounds coupon/stock work per order.
const MAX_ORDER_ITEMS = 100;

// ─────────────────────────────────────────────────────────────────────────────
// Section 1: Cart Validation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Validate and enrich cart items with product data.
 * Returns validated items and computed aggregates.
 */
async function validateCartItems(orderItems) {
  const productIds = [...new Set(orderItems.map((i) => String(i.product)))];
  const products = await Product.find({ _id: { $in: productIds } })
    .select("name price stock category images")
    .lean();

  const productMap = new Map(products.map((p) => [p._id.toString(), p]));
  const validatedItems = [];
  let subtotal = 0;
  let itemCount = 0;
  const categories = new Set();
  const productIdsInCart = new Set();

  for (const item of orderItems) {
    const productId = String(item.product);
    const product = productMap.get(productId);

    if (!product) {
      throw new ErrorHandler(`Product not found: ${item.product}`, 404);
    }

    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new ErrorHandler(`Invalid quantity for product: ${product.name}`, 400);
    }

    if (product.stock < quantity) {
      throw new ErrorHandler(`Insufficient stock for product: ${product.name}`, 400);
    }

    validatedItems.push({ product, quantity });
    subtotal += product.price * quantity;
    itemCount += quantity;
    if (product.category) categories.add(product.category);
    productIdsInCart.add(productId);
  }

  return {
    validatedItems,
    subtotal,
    itemCount,
    categories: [...categories],
    productIdsInCart: [...productIdsInCart],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Section 2: Coupon Processing
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Evaluate and resolve coupon eligibility.
 */
async function processCoupon(couponCode, userId, cartContext) {
  if (!couponCode) return null;

  let isFirstOrder = true;
  if (userId) {
    const priorOrderCount = await Order.countDocuments({
      user: userId,
      paidAt: { $exists: true },
    });
    isFirstOrder = priorOrderCount === 0;
  }

  const verdict = await couponService.evaluateForCart(couponCode, {
    subtotal: cartContext.subtotal,
    itemCount: cartContext.itemCount,
    categories: cartContext.categories,
    productIds: cartContext.productIdsInCart,
    user: userId || null,
    isFirstOrder,
  });

  if (!verdict.valid) {
    throw new ErrorHandler(verdict.reason || "Coupon not valid", 400);
  }

  return verdict.coupon;
}

// ─────────────────────────────────────────────────────────────────────────────
// Section 3: Payment Verification
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verify Stripe PaymentIntent is valid for this order.
 */
async function verifyPayment(paymentInfo, totalPrice) {
  // Check for duplicate use
  const existing = await Order.findOne({ "paymentInfo.id": paymentInfo.id });
  if (existing) {
    throw new ErrorHandler("PaymentIntent already used for another order", 409);
  }

  // Retrieve and verify intent
  let intent;
  try {
    intent = await paymentService.retrievePaymentIntent(paymentInfo.id);
  } catch (_e) {
    throw new ErrorHandler("Invalid PaymentIntent ID", 402);
  }

  if (intent.status !== "succeeded") {
    throw new ErrorHandler("Payment not completed", 402);
  }

  const expectedAmount = Math.round(totalPrice * 100);
  if (intent.amount !== expectedAmount) {
    throw new ErrorHandler("Payment amount mismatch", 400);
  }

  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Section 4: Order Persistence
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Persist order with stock deduction in a transaction.
 */
async function persistOrder({
  shippingInfo,
  orderItems,
  paymentInfo,
  pricing,
  coupon,
  currency,
  currencyRate,
  userId,
  guestEmail,
}) {
  return withTransactionAndRetry(async (session) => {
    // Create order document
    const newOrder = await Order.create(
      [
        {
          shippingInfo,
          orderItems: orderItems.map((item) => ({
            name: item.product.name,
            price: item.product.price,
            quantity: item.quantity,
            image: item.product.images?.[0]?.url || item.product.image || "",
            product: item.product._id,
          })),
          paymentInfo,
          itemPrice: pricing.itemPrice,
          taxPrice: pricing.taxPrice,
          shippingPrice: pricing.shippingPrice,
          discount: pricing.discount,
          coupon: pricing.coupon || undefined,
          totalPrice: pricing.totalPrice,
          currency,
          currencyRate,
          paidAt: Date.now(),
          ...(userId ? { user: userId } : {}),
        },
      ],
      { session }
    );

    // Deduct stock atomically. The conditional update only decrements when
    // stock >= quantity, so two concurrent orders cannot oversell: the loser
    // hits a write conflict on commit and is retried by withTransactionAndRetry.
    for (const item of orderItems) {
      const result = await Product.findOneAndUpdate(
        { _id: item.product._id, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity } },
        { session, returnDocument: "after", runValidators: true }
      );
      if (!result) {
        throw new ErrorHandler(`Insufficient stock for product: ${item.product}`, 400);
      }
    }

    // Redeem coupon if used
    if (coupon) {
      await couponService.redeemInTransaction({
        code: coupon.code,
        userId: userId || null,
        email: guestEmail || null,
        orderId: newOrder[0]._id,
        discountAmount: pricing.discount,
        session,
      });
    }

    const orderDoc = newOrder[0];

    // Guest path: attach claim token
    if (!userId) {
      const claimToken = mintClaimToken(orderDoc._id.toString(), guestEmail);
      orderDoc.guestEmail = guestEmail;
      orderDoc.claimTokenHash = crypto.createHash("sha256").update(claimToken).digest("hex");
      await orderDoc.save({ session });
      return { order: orderDoc, claimToken };
    }

    return orderDoc;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Section 5: Notifications
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Send order confirmation email after the response has been sent, so the
 * client is never blocked on SMTP latency or timeouts. Best-effort: a
 * failed email never invalidates an already-paid order.
 *
 * Resolves the recipient email for authenticated users from the DB (guest
 * email is passed straight through), then delegates to emailService.
 */
async function sendOrderConfirmationAfterCreate(order, userId, guestEmail) {
  let email = guestEmail || null;
  let name = null;

  if (userId && !email) {
    try {
      const userDoc = await User.findById(userId).select("name email").lean();
      email = userDoc?.email || null;
      name = userDoc?.name || null;
    } catch (e) {
      logger.warn(`Order confirmation lookup failed for ${userId}: ${e.message}`);
    }
  }

  if (!email) {
    logger.warn(`Order confirmation skipped for order ${order._id}: no recipient email`);
    return;
  }

  try {
    await emailService.sendOrderConfirmation(email, order, name);
    logger.info(
      `Order confirmation email sent (after response) for order ${order._id}` +
        (userId ? ` to user ${userId}` : ` to guest ${guestEmail}`)
    );
  } catch (error) {
    // Best-effort: the order is already committed and paid. Operators see
    // the log line; the user can fetch their order from /orders/me.
    logger.error(`Order confirmation email failed for order ${order._id}: ${error.message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Entry Point
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create an order with full verification:
 * 1. Prefetch and validate products
 * 2. Resolve optional coupon
 * 3. Compute server-side pricing
 * 4. Verify Stripe PaymentIntent
 * 5. Persist order + deduct stock + redeem coupon in transaction
 * 6. Refresh coupon cache
 * 7. Send order confirmation email
 *
 * @param {object} data - Order data
 * @param {import('mongoose').Types.ObjectId} userId
 * @returns {Promise<object>}
 */
async function createOrder(
  { shippingInfo, orderItems, paymentInfo, currency = "USD", currencyRate = 1, couponCode },
  userId,
  opts = {}
) {
  const guestEmail = opts.guestEmail ? sanitizeEmail(opts.guestEmail) : null;

  if (!userId && !guestEmail) {
    throw new ErrorHandler("Email is required for guest checkout", 400);
  }

  if (!Array.isArray(orderItems) || orderItems.length === 0) {
    throw new ErrorHandler("At least one order item is required", 400);
  }

  if (orderItems.length > MAX_ORDER_ITEMS) {
    throw new ErrorHandler(`Order too large: maximum ${MAX_ORDER_ITEMS} items per order`, 400);
  }

  // 1. Validate cart
  const cart = await validateCartItems(orderItems);

  // 2. Process coupon
  const coupon = await processCoupon(couponCode, userId, cart);

  // 3. Compute pricing
  const pricing = await computeOrderPricing(orderItems, coupon, cart.validatedItems);

  // 4. Verify payment
  await verifyPayment(paymentInfo, pricing.totalPrice);

  // 5. Persist order — embed DB-authoritative line items (name/price/image
  //    from the product, quantity from the validated cart), never the raw
  //    client array (B6).
  const result = await persistOrder({
    shippingInfo,
    orderItems: cart.validatedItems,
    paymentInfo,
    pricing,
    coupon,
    currency,
    currencyRate,
    userId,
    guestEmail,
  });

  // 6. Refresh coupon cache (best-effort)
  if (coupon) {
    try {
      await couponService.refreshCache();
    } catch (_e) {
      /* non-fatal */
    }
  }

  // 7. Confirmation email is sent by the controller AFTER the response
  //    (sendOrderConfirmationAfterCreate) so SMTP latency never blocks
  //    the client. Best-effort here too.
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function sanitizeEmail(email) {
  return String(email).toLowerCase().trim();
}

module.exports = { createOrder, sendOrderConfirmationAfterCreate };
