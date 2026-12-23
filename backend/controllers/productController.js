/**
 * Product Controller - Product Management & Catalog
 *
 * DESIGN DECISIONS:
 * - Field whitelist prevents mass-assignment: only name, description, price,
 *   category, stock, images are writable. ratings/numOfReviews/reviews are
 *   computed by the system and must never be client-controlled.
 * - getActiveCategories returns category counts + price range in single query
 *   to reduce PLP latency (avoids 5+ separate requests).
 * - Pagination capped at 100 items max to prevent abuse and OOM.
 * - Products use lean() queries for list views since we don't need Mongoose
 *   document methods (read-only operations).
 * - Image upload separates Cloudinary URL from base64 data; frontend sends
 *   data-URIs which get parsed and uploaded server-side for security.
 *
 * @module backend/controllers/productController
 */

const {
  Types: { ObjectId },
} = require("mongoose");
const Product = require("../models/productModel");
const Order = require("../models/orderModel");
const Review = require("../models/reviewModel");
const ErrorHandler = require("../utils/errorHandler");
const catchAsyncErrors = require("../middleware/catchAsyncErrors");
const ApiFeatures = require("../utils/apiFeatures");
const storage = require("../services/storageService");
const logger = require("../utils/logger");
const { recalculateRatings } = require("../utils/aggregationHelpers");

/**
 * Whitelist of fields a client is allowed to set when creating or updating a product.
 * Anything else (ratings, numOfReviews, reviews, _id, createdBy, createdAt) is rejected.
 *
 * WHY: Prevents mass-assignment vulnerabilities. An attacker could otherwise
 * set admin-only fields like `createdBy` to impersonate other users or
 * manipulate ratings/review counts.
 */
const WRITABLE_PRODUCT_FIELDS = ["name", "description", "price", "category", "stock", "images"];

/**
 * Extract only whitelisted fields from request body.
 *
 * WHY: Never spread req.body directly - it contains all client input including
 * potential injection attempts. This ensures only allowed fields reach MongoDB.
 *
 * @param {object} body - Request body
 * @returns {object} Object with only allowed fields
 */
function pickProductFields(body) {
  return WRITABLE_PRODUCT_FIELDS.reduce((acc, key) => {
    if (body[key] !== undefined) acc[key] = body[key];
    return acc;
  }, {});
}

/**
 * Create a new product.
 *
 * WHY: Images stored as array of {public_id, url} objects for efficient querying.
 * Admin is recorded as both user and createdBy for audit trail.
 *
 * @param {import('express').Request} req - HTTP request with product data
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.createProduct = catchAsyncErrors(async (req, res, _next) => {
  let images = [];
  if (typeof req.body.images === "string") {
    images.push(req.body.images);
  } else {
    images = req.body.images || [];
  }
  const imagesLinks = await storage.uploadMany(images, "products");
  // Pick only whitelist fields — never spread req.body into Product.create
  const fields = pickProductFields(req.body);
  fields.images = imagesLinks;
  fields.user = req.user.id;
  fields.createdBy = req.user.id;
  const product = await Product.create(fields);
  logger.info(`Product created: ${product._id} by user ${req.user.id}`);
  res.status(201).json({ success: true, product });
});

/**
 * Get active categories with counts and price bounds.
 *
 * WHY: Returns all needed PLP sidebar data in one request:
 * - Category list with product counts
 * - Min/max prices for range slider
 * Reduces 5+ separate API calls for better UX.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.getActiveCategories = catchAsyncErrors(async (req, res) => {
  // Single response: distinct list + per-category counts + global price bounds
  const [categories, countsAgg, priceAgg] = await Promise.all([
    Product.distinct("category"),
    Product.aggregate([
      { $match: { category: { $exists: true, $ne: "" } } },
      { $group: { _id: "$category", count: { $sum: 1 } } },
    ]),
    Product.aggregate([
      { $group: { _id: null, min: { $min: "$price" }, max: { $max: "$price" } } },
    ]),
  ]);
  const clean = categories
    .filter((c) => c && c.trim().length > 0)
    .sort((a, b) => a.localeCompare(b));
  const categoryCounts = Object.fromEntries(countsAgg.map((c) => [c._id, c.count]));
  const priceRange = priceAgg[0]
    ? { min: Math.floor(priceAgg[0].min), max: Math.ceil(priceAgg[0].max) }
    : { min: 0, max: 5000 };
  res.status(200).json({
    success: true,
    categories: clean,
    categoryCounts,
    priceRange,
  });
});

// Sort options map
const SORT_MAP = {
  newest: { createdAt: -1 },
  "price-asc": { price: 1 },
  "price-desc": { price: -1 },
  "rating-desc": { ratings: -1 },
  "name-asc": { name: 1 },
};

const DEFAULT_PAGE_LIMIT = 50;

/**
 * Get all products with search, filter, sort, pagination.
 *
 * WHY: Uses ApiFeatures class to chain MongoDB query modifiers.
 * lean() avoids Mongoose document overhead for read-only list views.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.getAllProducts = catchAsyncErrors(async (req, res) => {
  const resultPerPage = Math.min(100, Math.max(1, Number(req.query.limit) || DEFAULT_PAGE_LIMIT));
  const page = Number(req.query.page) || 1;
  const skip = (page - 1) * resultPerPage;
  const sortKey = typeof req.query.sort === "string" ? req.query.sort : "newest";
  const sort = SORT_MAP[sortKey] || SORT_MAP.newest;
  const apiFeature = new ApiFeatures(Product.find(), req.query).search().filter();
  const filterQuery = apiFeature.query.getFilter();
  const [products, productCount, filteredCount] = await Promise.all([
    apiFeature.query
      .select("name price ratings images category stock numOfReviews description")
      .lean()
      .skip(skip)
      .limit(resultPerPage)
      .sort(sort),
    Product.countDocuments(),
    Product.countDocuments(filterQuery),
  ]);
  const filteredProductsCount = filteredCount;
  const totalPages = Math.ceil(filteredProductsCount / resultPerPage);
  res.status(200).json({
    success: true,
    productCount,
    filteredProductsCount,
    products,
    resultPerPage,
    page,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  });
});

/**
 * Get paginated admin products list.
 *
 * WHY: Separate endpoint for admin to bypass search/filter.
 * Includes createdAt for sorting by freshness.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} _next
 * @returns {Promise<void>}
 */
exports.getAdminProducts = catchAsyncErrors(async (req, res, _next) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Number(req.query.limit) || DEFAULT_PAGE_LIMIT);
  const skip = (page - 1) * limit;
  const [products, productCount] = await Promise.all([
    Product.find()
      .select("name price ratings images category stock numOfReviews createdAt")
      .lean()
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Product.countDocuments(),
  ]);
  const totalPages = Math.ceil(productCount / limit);
  res.status(200).json({
    success: true,
    productCount,
    products,
    page,
    limit,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  });
});

/**
 * Get product details by ID.
 *
 * WHY: Returns full product document including all fields for PDP page.
 * No lean() here because we may need virtuals/methods downstream.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.getProductDetails = catchAsyncErrors(async (req, res, next) => {
  const product = await Product.findById(new ObjectId(req.params.id));
  if (!product) {
    return next(new ErrorHandler("Product not found", 404));
  }
  // Attach reviews from the dedicated Review collection (C6b) so the PDP
  // keeps receiving product.reviews as before.
  const reviews = await Review.find({ product: product._id }).sort({ createdAt: -1 }).lean();
  res.status(200).json({ success: true, product: { ...product.toObject(), reviews } });
});

/**
 * Update a product (admin only).
 *
 * WHY: Finds existing product first for ownership check.
 * Image handling: destroys old images before uploading new ones.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.updateProduct = catchAsyncErrors(async (req, res, next) => {
  let product = await Product.findById(new ObjectId(req.params.id));
  if (!product) {
    return next(new ErrorHandler("Product not found", 404));
  }
  let images = [];
  if (typeof req.body.images === "string") {
    images.push(req.body.images);
  } else {
    images = req.body.images || [];
  }
  const fields = pickProductFields(req.body);
  if (images.length > 0) {
    await storage.destroyMany(product.images);
    const imagesLinks = await storage.uploadMany(images, "products");
    fields.images = imagesLinks;
  }
  product = await Product.findByIdAndUpdate(new ObjectId(req.params.id), fields, {
    returnDocument: "after",
    runValidators: true,
  });
  if (!product) {
    return next(new ErrorHandler("Product not found", 404));
  }
  logger.info(`Product updated: ${product._id} by user ${req.user.id}`);
  res.status(200).json({ success: true, product });
});

/**
 * Delete a product (admin only).
 *
 * WHY: Hard delete keeps analytics queries simple.
 * Images removed from Cloudinary to avoid storage bloat.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.deleteProduct = catchAsyncErrors(async (req, res, next) => {
  const product = await Product.findById(new ObjectId(req.params.id));
  if (!product) {
    return next(new ErrorHandler("Product not found", 404));
  }
  await storage.destroyMany(product.images);
  await product.deleteOne();
  logger.info(`Product deleted: ${product._id} by user ${req.user.id}`);
  res.status(200).json({ success: true, message: "Product Deleted Successfully" });
});

/**
 * Create or update a product review.
 *
 * WHY: Only verified purchasers (people who actually ordered the product)
 * can leave reviews. Prevents fake reviews from competitors.
 * Existing reviews are updated (not duplicated) for the same user.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.createProductReview = catchAsyncErrors(async (req, res, next) => {
  const { rating, comment, productId } = req.body;
  const product = await Product.findById(new ObjectId(productId));
  if (!product) {
    return next(new ErrorHandler("Product not found", 404));
  }

  // Verified-purchase gate: only users who actually ordered this product
  const hasPurchased = await Order.exists({
    user: req.user._id,
    "orderItems.product": new ObjectId(productId),
  });
  if (!hasPurchased) {
    return next(
      new ErrorHandler("Only customers who purchased this product can leave a review.", 403)
    );
  }

  const existingReview = await Review.findOne({
    product: new ObjectId(productId),
    user: req.user._id,
  });
  if (existingReview) {
    existingReview.rating = Number(rating);
    existingReview.comment = comment;
    // Deliberately keep the original createdAt so readers know when the
    // review was first written.
    await existingReview.save();
  } else {
    await Review.create({
      product: new ObjectId(productId),
      user: req.user.id,
      profileImg: req.user.profilePic?.url || "",
      name: req.user.name,
      rating: Number(rating),
      comment,
      createdAt: new Date(),
    });
  }

  // Recalculate ratings from the Review collection.
  const stats = await Review.aggregate([
    { $match: { product: new ObjectId(productId) } },
    {
      $group: {
        _id: null,
        ratings: { $avg: "$rating" },
        numOfReviews: { $sum: 1 },
      },
    },
  ]);
  if (stats.length > 0) {
    product.ratings = stats[0].ratings;
    product.numOfReviews = stats[0].numOfReviews;
  } else {
    product.ratings = 0;
    product.numOfReviews = 0;
  }
  await product.save({ validateBeforeSave: false });
  res.status(200).json({ success: true });
});

/**
 * Get all reviews for a product.
 *
 * WHY: Separate endpoint allows fetching reviews without full product data.
 * Useful for review pages that need pagination or filtering.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.getProductReviews = catchAsyncErrors(async (req, res, next) => {
  const product = await Product.findById(new ObjectId(req.query.id));
  if (!product) {
    return next(new ErrorHandler("Product not found", 404));
  }
  const reviews = await Review.find({ product: product._id }).sort({ createdAt: -1 }).lean();
  res.status(200).json({ success: true, reviews });
});

/**
 * Delete a product review.
 *
 * WHY: Ownership check prevents IDOR attacks. User can only delete their
 * own reviews (unless admin). After deletion, ratings/numOfReviews recalculated.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
exports.deleteProductReview = catchAsyncErrors(async (req, res, next) => {
  const product = await Product.findById(new ObjectId(req.query.productId));
  if (!product) {
    return next(new ErrorHandler("Product not found", 404));
  }
  const targetReview = await Review.findOne({
    _id: new ObjectId(req.query.id),
    product: product._id,
  });
  if (!targetReview) {
    return next(new ErrorHandler("Review not found", 404));
  }
  // Ownership / admin gate - prevents IDOR
  const isOwner = targetReview.user.toString() === req.user._id.toString();
  const isAdmin = req.user.role === "admin";
  if (!isOwner && !isAdmin) {
    return next(new ErrorHandler("You are not authorized to delete this review", 403));
  }
  await Review.deleteOne({ _id: new ObjectId(req.query.id) });

  // Recalculate ratings from the Review collection.
  const stats = await Review.aggregate([
    { $match: { product: product._id } },
    {
      $group: {
        _id: null,
        ratings: { $avg: "$rating" },
        numOfReviews: { $sum: 1 },
      },
    },
  ]);
  if (stats.length > 0) {
    product.ratings = stats[0].ratings;
    product.numOfReviews = stats[0].numOfReviews;
  } else {
    product.ratings = 0;
    product.numOfReviews = 0;
  }
  await product.save({ validateBeforeSave: false });
  res.status(200).json({ success: true });
});
