const catchAsyncErrors = require("../middleware/catchAsyncErrors");
const ErrorHandler = require("../utils/errorHandler");
const Order = require("../models/orderModel");
const logger = require("../utils/logger");
const paymentService = require("../services/paymentService");
const checkoutService = require("../services/checkoutService");
const unfulfilledPaymentService = require("../services/unfulfilledPaymentService");

// Fail fast in production if STRIPE_WEBHOOK_SECRET is not set. Without it the
// webhook returns 500 on every Stripe call, Stripe retries until it gives up,
// and paidAt / orderStatus never get backfilled by Stripe. Sync /order/new
// still works (webhook is the redundant backup), but the app should not boot
// into production with a silently-broken webhook.
if (process.env.NODE_ENV?.toLowerCase() === "production" && !process.env.STRIPE_WEBHOOK_SECRET) {
  throw new Error(
    "STRIPE_WEBHOOK_SECRET is required in production. Set it in the environment " +
      "(whsec_ value from the Stripe dashboard) before starting the server."
  );
}

/**
 * Create a Stripe PaymentIntent and return the client secret to the frontend.
 *
 * Security: amount is computed server-side from authoritative DB prices via
 * pricing.js, NOT from the client. A body of `{ amount: 1 }` is rejected with
 * 400 — clients cannot choose their own charge amount.
 *
 * Optional `couponCode`: when supplied, the server runs the engine's
 * eligibility + reward on the same items so the PaymentIntent amount matches
 * what /order/new will eventually verify. Without it we mint for the
 * undiscounted total — fine for cash-only carts, but coupon users would hit
 * "Payment amount mismatch" at /order/new.
 *
 * @param {import('express').Request}  req - Body: { orderItems: [{ product, quantity }], couponCode?: string }
 */
exports.processPayment = catchAsyncErrors(async (req, res, next) => {
  if (req.body && Object.prototype.hasOwnProperty.call(req.body, "amount")) {
    return next(
      new ErrorHandler(
        "Legacy { amount } requests are no longer accepted. Send { orderItems } instead.",
        400
      )
    );
  }

  if (!Array.isArray(req.body.orderItems) || req.body.orderItems.length === 0) {
    return next(new ErrorHandler("orderItems is required", 400));
  }

  let quoteResult;
  try {
    quoteResult = await checkoutService.quote(req.body.orderItems, {
      couponCode: req.body.couponCode,
      userId: req.user?._id || null,
    });
  } catch (err) {
    return next(err);
  }

  const { amountInCents, couponReason } = quoteResult;

  logger.info(
    `PaymentIntent mint: amount=${amountInCents} cents, coupon=${couponReason}, items=${req.body.orderItems.length}`
  );

  const myPayment = await paymentService.createPaymentIntent(amountInCents, {
    metadata: {
      company: "Mern Ecommerce",
      cartItems: JSON.stringify(
        req.body.orderItems.map((i) => ({ product: i.product, quantity: i.quantity }))
      ),
    },
  });

  res.status(200).json({
    success: true,
    client_secret: myPayment.client_secret,
  });
});

/**
 * Send the Stripe publishable key to the client.
 */
exports.sendStripeApiKey = catchAsyncErrors(async (req, res, _next) => {
  res.status(200).json({ stripeApiKey: process.env.STRIPE_API_KEY });
});

/**
 * Handle incoming Stripe webhook events.
 *
 * Security model:
 *  - This route intentionally bypasses CSRF protection — Stripe calls it
 *    from their servers and cannot supply a browser cookie.
 *  - Instead, every request is authenticated by verifying the
 *    stripe-signature header against the raw request body using
 *    HMAC-SHA256. Any tampered or forged payload is rejected with 401.
 */
exports.stripeWebhook = async (req, res) => {
  const sig = req.headers["stripe-signature"];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!webhookSecret) {
    logger.error("STRIPE_WEBHOOK_SECRET env var is not set — webhook rejected");
    return res.status(500).json({ success: false, message: "Webhook secret not configured" });
  }

  let event;
  try {
    event = paymentService.verifyWebhookSignature(req.body, sig, webhookSecret);
  } catch (err) {
    logger.warn(`Stripe webhook signature verification failed: ${err.message}`);
    return res.status(401).json({ success: false, message: `Webhook error: ${err.message}` });
  }

  switch (event.type) {
    case "payment_intent.succeeded": {
      const paymentIntent = event.data.object;
      logger.info(`Stripe payment_intent.succeeded: ${paymentIntent.id}`);

      let order;
      try {
        order = await Order.findOneAndUpdate(
          { "paymentInfo.id": paymentIntent.id },
          {
            "paymentInfo.status": "succeeded",
            paidAt: new Date(),
            // orderStatus default is already "Processing" (orderModel.js:158).
            // Leave a later admin-set status untouched — don't clobber it here.
          },
          { returnDocument: "after" }
        );
      } catch (dbErr) {
        logger.error(
          `Failed to update order for payment intent ${paymentIntent.id}: ${dbErr.message}`
        );
        return res.status(200).json({ received: true });
      }

      if (!order) {
        // No order exists yet — payment succeeded but /order/new was never
        // called (customer closed browser between confirmCardPayment and
        // placing the order). Record an unfulfilled payment so the customer
        // can recover via POST /payment/recover instead of losing their money.
        try {
          await unfulfilledPaymentService.recordSucceededPayment(paymentIntent);
        } catch (err) {
          logger.error(
            "Failed to record unfulfilled payment " + paymentIntent.id + ": " + err.message
          );
        }
        return res.status(200).json({ received: true });
      }

      // Amount reconciliation: the settled amount must match the order total.
      const expectedAmount = Math.round(order.totalPrice * 100);
      if (paymentIntent.amount !== expectedAmount) {
        logger.warn(
          `Amount mismatch for order ${order._id}: expected ${expectedAmount} cents, settled ${paymentIntent.amount} cents`
        );
      }
      break;
    }

    case "payment_intent.payment_failed": {
      const paymentIntent = event.data.object;
      logger.warn(`Stripe payment_intent.payment_failed: ${paymentIntent.id}`);
      try {
        await Order.findOneAndUpdate(
          { "paymentInfo.id": paymentIntent.id },
          { "paymentInfo.status": "failed" },
          { returnDocument: "after" }
        );
      } catch (dbErr) {
        logger.error(
          `Failed to update order for failed payment intent ${paymentIntent.id}: ${dbErr.message}`
        );
      }
      break;
    }

    default:
      logger.info(`Stripe webhook: unhandled event type ${event.type}`);
  }

  res.status(200).json({ received: true });
};

/**
 * Recover an unfulfilled payment: customer returns after a successful Stripe
 * payment that never became an Order. Verifies payment on Stripe, computes
 * pricing server-side, creates order with stock deduction in a transaction,
 * marks the unfulfilled payment record as fulfilled.
 *
 * Body: { shippingInfo: { address, city, state, country, zip, phone }, paymentIntentId: string }
 * Auth: optionalAuth — authenticated users attach user id; guests use shippingInfo.email
 */
exports.recoverPayment = catchAsyncErrors(async (req, res, next) => {
  console.error(
    "[DIAG recoverPayment] %s body=%j keys=%j",
    req.originalUrl,
    req.body,
    Object.keys(req.body || {})
  );
  const { shippingInfo, paymentIntentId } = req.body;

  if (!shippingInfo || !paymentIntentId) {
    return next(new ErrorHandler("shippingInfo and paymentIntentId are required", 400));
  }

  const result = await unfulfilledPaymentService.fulfill(paymentIntentId, {
    shippingInfo,
    userId: req.user ? req.user._id : null,
    guestEmail: req.user ? undefined : shippingInfo.email,
  });

  const orderDoc = result.order;
  res.status(201).json({
    success: true,
    order: orderDoc,
    recovered: true,
  });
});
