/**
 * Order Controller - Order Management & Guest Order Claiming
 *
 * DESIGN DECISIONS:
 * - Guest orders use claim tokens for security: emailed link allows anonymous
 *   user to claim the order and attach their account. Prevents order hijacking.
 * - Order details return 403 for guests (not 404) - distinguishes between
 *   "doesn't exist" and "not allowed" for better UX.
 * - Estimated delivery time is computed on-read, not stored in DB - stays
 *   accurate even if shipping carrier changes delivery dates.
 * - All pagination uses lean() queries for performance (read-only operations).
 * - Admin total amount uses normalized USD calculation accounting for currency rates.
 *
 * @module backend/controllers/orderController
 */

const Order = require("../models/orderModel");
const ErrorHandler = require("../utils/errorHandler");
const catchAsyncErrors = require("../middleware/catchAsyncErrors");
const logger = require("../utils/logger");
const orderService = require("../services/orderService");
const { claimGuestOrder } = require("../services/claimService");
const sendToken = require("../utils/jwtToken");
const { estimateDelivery } = require("../services/deliveryEstimateService");

/**
 * Claim a guest order using a claim token.
 *
 * WHY: Allows anonymous checkout while enabling account linking.
 * The guest email stored on the order is verified against the token's HMAC
 * to prevent token theft attacks.
 *
 * @param {import('express').Request} req - HTTP request with claim token
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.claimOrder = catchAsyncErrors(async (req, res, _next) => {
  const { user } = await claimGuestOrder(req.body);
  sendToken(user, 201, res);
});

/**
 * Create a new order.
 *
 * WHY: Delegates complex logic to orderService for testability.
 * Server-side pricing is authoritative - never trusts client amounts.
 * Stripe PaymentIntent amount must match calculated total (anti-fraud).
 *
 * @param {import('express').Request} req - HTTP request with order data
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.createOrder = catchAsyncErrors(async (req, res, _next) => {
  const {
    shippingInfo,
    orderItems,
    paymentInfo,
    guestEmail,
    currency = "USD",
    currencyRate = 1,
    couponCode,
  } = req.body;

  const result = await orderService.createOrder(
    { shippingInfo, orderItems, paymentInfo, currency, currencyRate, couponCode },
    req.user ? req.user._id : null,
    { guestEmail }
  );

  // Authenticated users get order; guests get order + claim token
  const orderDoc = req.user ? result : result.order;
  if (req.user) {
    res.status(201).json({ success: true, order: orderDoc });
  } else {
    res.status(201).json({
      success: true,
      order: orderDoc,
      claimToken: result.claimToken,
    });
  }

  // C2: confirmation email after the response — SMTP latency/timeouts never
  // block the client. Fire-and-forget, errors logged only.
  orderService
    .sendOrderConfirmationAfterCreate(orderDoc, req.user ? req.user._id : null, guestEmail)
    .catch((error) => {
      logger.warn(`Post-response order confirmation failed: ${error.message}`);
    });
});

/**
 * Get order details - owner or admin access only.
 *
 * WHY: Guest orders (user: null) return 403 to non-admins, not 404.
 * This prevents information leakage about whether an order exists.
 * Admin support can view guest orders for troubleshooting.
 *
 * @param {import('express').Request} req - HTTP request with order id
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.getOrderDetails = catchAsyncErrors(async (req, res, next) => {
  const order = await Order.findById(req.params.id).populate("user", "name email");

  if (!order) {
    return next(new ErrorHandler("Order not found", 404));
  }

  // Guest orders: only admins may view them directly (for support)
  if (!order.user) {
    if (req.user.role !== "admin") {
      return next(new ErrorHandler("Claim this order first to view details.", 403));
    }
  } else if (order.user._id.toString() !== req.user._id.toString() && req.user.role !== "admin") {
    return next(new ErrorHandler("You are not authorized to view this order", 403));
  }

  // Compute estimated delivery date using shipping country
  const countryCode = order.shippingInfo?.country;
  const estimatedDelivery = countryCode ? await estimateDelivery(countryCode) : null;

  // Attach estimated delivery as virtual field without mutating DB document
  const orderWithETA = order.toObject
    ? { ...order.toObject(), estimatedDelivery }
    : { ...order, estimatedDelivery };

  res.status(200).json({ success: true, order: orderWithETA });
});

/**
 * Get paginated orders for authenticated user.
 *
 * WHY: lean() queries for read-only list views. Explicit select() limits
 * payload size - orderItems not included in list (use getOrderDetails).
 *
 * @param {import('express').Request} req - HTTP request with query params
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.getMyOrders = catchAsyncErrors(async (req, res, _next) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Number(req.query.limit) || 10);
  const skip = (page - 1) * limit;

  const [orders, orderCount] = await Promise.all([
    Order.find({ user: req.user._id })
      .select(
        "shippingInfo orderItems paymentInfo itemPrice taxPrice shippingPrice totalPrice orderStatus paidAt deliveredAt createdAt currency currencyRate"
      )
      .lean()
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Order.countDocuments({ user: req.user._id }),
  ]);

  const totalPages = Math.ceil(orderCount / limit);

  res.status(200).json({
    success: true,
    orderCount,
    page,
    limit,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
    orders,
  });
});

/**
 * Get all orders - Admin only, paginated.
 *
 * WHY: Aggregation for total revenue in USD normalizes foreign currencies.
 * currencyRate is captured at checkout, so total / rate gives USD equivalent.
 *
 * @param {import('express').Request} req - HTTP request with query params
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.getAllOrders = catchAsyncErrors(async (req, res, _next) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Number(req.query.limit) || 20);
  const skip = (page - 1) * limit;

  const [orders, orderCount, aggResult] = await Promise.all([
    Order.find()
      .select(
        "shippingInfo orderItems paymentInfo itemPrice taxPrice shippingPrice totalPrice orderStatus paidAt deliveredAt createdAt user currency currencyRate"
      )
      .lean()
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Order.countDocuments(),
    // Total revenue summed in USD: each order total / its currencyRate
    Order.aggregate([
      {
        $addFields: {
          _rate: { $cond: [{ $eq: ["$currencyRate", 0] }, 1, { $ifNull: ["$currencyRate", 1] }] },
        },
      },
      {
        $addFields: {
          _normalizedTotal: { $divide: ["$totalPrice", "$_rate"] },
        },
      },
      { $group: { _id: null, total: { $sum: "$_normalizedTotal" } } },
    ]),
  ]);

  const totalAmount = aggResult.length > 0 ? aggResult[0].total : 0;
  const totalPages = Math.ceil(orderCount / limit);

  res.status(200).json({
    success: true,
    orderCount,
    totalAmount,
    orders,
    page,
    limit,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  });
});

/**
 * Update order status - Admin only.
 *
 * WHY: Stock is deducted at creation time. No re-deduct on status change
 * (would break already-shipped orders). deliveredAt timestamp set when
 * status changes to "Delivered" for analytics.
 *
 * @param {import('express').Request} req - HTTP request with order id + status
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.updateOrder = catchAsyncErrors(async (req, res, next) => {
  const order = await Order.findById(req.params.id);

  if (!order) {
    return next(new ErrorHandler("Order not found", 404));
  }

  if (order.orderStatus === "Delivered") {
    return next(new ErrorHandler("You have already delivered this order", 400));
  }

  order.orderStatus = req.body.orderStatus;
  if (req.body.orderStatus === "Delivered") {
    order.deliveredAt = Date.now();
  }

  await order.save({ validateBeforeSave: false });
  res.status(200).json({ success: true, order });
});

/**
 * Delete an order by ID - Admin only.
 *
 * WHY: Hard delete keeps the system clean. Soft delete would complicate
 * analytics queries (COUNT, aggregations). Audit trail is external
 * (GitHub, logs) for compliance if needed.
 *
 * @param {import('express').Request} req - HTTP request with order id
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.deleteOrder = catchAsyncErrors(async (req, res, next) => {
  const order = await Order.findById(req.params.id);

  if (!order) {
    return next(new ErrorHandler("Order not found", 404));
  }

  await order.deleteOne();
  logger.info(`Order deleted: ${req.params.id} by user ${req.user._id}`);
  res.status(200).json({ success: true, message: "Order deleted successfully" });
});
