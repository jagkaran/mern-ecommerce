/**
 * ApiFeatures — chainable query builder for Product listings.
 *
 * Usage:
 *   const api = new ApiFeatures(Product.find(), req.query)
 *     .search()
 *     .filter();
 *   const products = await api.query;
 *   api.pagination(8);
 *   const paginated = await api.query.clone();
 */
class ApiFeatures {
  constructor(query, queryStr) {
    this.query = query;
    this.queryStr = queryStr;
  }

  /**
   * Max length for a search keyword. Longer values are treated as no-op
   * instead of being compiled into a $regex — caps ReDoS/Regex DoS surface
   * from attacker-controlled patterns.
   * @type {number}
   */
  static get MAX_KEYWORD_LENGTH() {
    return 100;
  }

  search() {
    const rawKeyword = this.queryStr.keyword;
    if (typeof rawKeyword !== "string" || rawKeyword.length === 0) {
      this.query = this.query.find({});
      return this;
    }

    // Cap keyword length before it ever reaches $text.
    if (rawKeyword.length > ApiFeatures.MAX_KEYWORD_LENGTH) {
      this.query = this.query.find({}); // no-op match-all: refuse oversized keyword
      return this;
    }

    // $text full-text search against the text index on { name, description }
    // (productModel.js:100). Stemming + stop-word handling give more relevant
    // results than substring $regex matching. $text is case-insensitive by
    // default and needs no regex escaping.
    this.query = this.query.find({
      $text: { $search: rawKeyword },
    });
    return this;
  }

  filter() {
    // Spread to avoid mutating the original queryStr reference
    const queryFilter = { ...this.queryStr };

    // Strip pagination / search / sort fields before passing to MongoDB.
    // `sort` is handled separately by the controller via SORT_MAP — leaving
    // it here would turn e.g. ?sort=price-asc into a Mongo filter criterion
    // that matches nothing (Product schema has no `sort` field).
    ["keyword", "page", "limit", "sort"].forEach((key) => delete queryFilter[key]);

    // Convert gt/gte/lt/lte to MongoDB $ operators
    let queryStr = JSON.stringify(queryFilter);
    queryStr = queryStr.replace(/\b(gt|gte|lt|lte)\b/g, (key) => `$${key}`);

    this.query = this.query.find(JSON.parse(queryStr));
    return this;
  }

  /**
   * Get the filter object for counting
   * @returns {Object} The filter object
   */
  getFilter() {
    const queryFilter = { ...this.queryStr };

    // Strip pagination / search / sort fields before passing to MongoDB.
    // See filter() above for why `sort` is in this list.
    ["keyword", "page", "limit", "sort"].forEach((key) => delete queryFilter[key]);

    // Convert gt/gte/lt/lte to MongoDB $ operators
    let queryStr = JSON.stringify(queryFilter);
    queryStr = queryStr.replace(/\b(gt|gte|lt|lte)\b/g, (key) => `$${key}`);

    return JSON.parse(queryStr);
  }

  pagination(resultPerPage) {
    const currentPage = Number(this.queryStr.page) || 1;
    const skip = resultPerPage * (currentPage - 1);

    this.query = this.query.limit(resultPerPage).skip(skip);
    return this;
  }
}

module.exports = ApiFeatures;
