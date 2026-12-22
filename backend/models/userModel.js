const mongoose = require("mongoose");
const validator = require("validator");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, "Please enter your name"],
    maxLength: [30, "Name cannot exceed 30 characters"],
    minlength: [4, "Name should have atleast 4 characters"],
  },
  email: {
    type: String,
    required: [true, "Please enter your email"],
    // unique:true already creates an index on this field internally.
    // Do NOT add a separate userSchema.index({ email: 1 }) — that would
    // create a second identical index, triggering the Mongoose duplicate
    // index warning on every startup and forcing the DB to maintain two
    // redundant structures for every write.
    unique: true,
    validate: [validator.isEmail, "Please enter a valid email"],
  },
  password: {
    type: String,
    required: [true, "Please enter your Password"],
    select: false,
    minlength: [8, "Password must be greater than 8 characters"],
  },
  profilePic: {
    public_id: String,
    url: String,
    // Both fields default to undefined when missing. Required only when a
    // client uploads an avatar; bare register-without-avatar now succeeds
    // and the auth flow no longer 500s on missing Cloudinary config.
  },
  role: {
    type: String,
    default: "user",
    // Enum constraint enforced at the DB/ODM layer so no arbitrary role
    // string can be set by a MongoDB operator, admin-panel typo, or a
    // direct DB write that bypasses the API.
    enum: {
      values: ["user", "admin"],
      message: "Role must be one of: user, admin",
    },
  },
  createdAt: {
    type: Date,
    // Date.now (no parentheses) is a function reference that Mongoose calls
    // per-document at insert time. Date.now() would be evaluated once at
    // module load and every user would get the same timestamp.
    default: Date.now,
  },
  resetPasswordToken: {
    type: String,
    select: false, // never leak password-reset token in query results or JSON
  },
  resetPasswordExpire: {
    type: Date,
    select: false, // never leak password-reset expiry in query results or JSON
  },
  wishlist: [
    {
      product: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Product",
        required: true,
      },
      addedAt: {
        type: Date,
        default: Date.now,
      },
    },
  ],
});

// Only non-unique secondary indexes go here.
// The email unique index is managed by the schema field definition above.
userSchema.index({ createdAt: -1 }); // For sorting by creation date

/**
 * Strip secrets from any JSON serialization of a user document
 * (res.json({ user }), res.send(user), etc.). select: false already keeps
 * password/reset fields out of query projections, but an explicitly selected
 * document (e.g. login with .select("+password")) would still serialize them,
 * so the transform is the single enforcement point.
 *
 * @param {object} doc - Mongoose document being serialized
 * @param {object} ret - Plain object about to be JSON-serialized
 * @returns {object} ret with secret fields removed
 */
userSchema.set("toJSON", {
  transform: function (_doc, ret) {
    delete ret.password;
    delete ret.resetPasswordToken;
    delete ret.resetPasswordExpire;
    return ret;
  },
});

// Mongoose 9 removed the `next` callback from middleware hooks; async functions
// signal completion by returning a Promise. Returning `undefined` from an
// async hook short-circuits the chain (equivalent to calling `next()` with
// no argument). See https://mongoosejs.com/docs/middleware.html.
userSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, 10);
});

// JWT Token
userSchema.methods.getJWTToken = function () {
  return jwt.sign({ id: this._id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE,
  });
};

// Compare password
userSchema.methods.comparePassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

// Reset password token
userSchema.methods.getResetPasswordToken = function () {
  // Generating token
  const resetToken = crypto.randomBytes(20).toString("hex");

  // Hash the token before storing — plain-text tokens in the DB would be
  // exploitable if the collection is ever read by an attacker.
  this.resetPasswordToken = crypto.createHash("sha256").update(resetToken).digest("hex");

  // Reset token expire time
  this.resetPasswordExpire = Date.now() + 15 * 60 * 1000;

  return resetToken;
};

module.exports = mongoose.model("User", userSchema);
