const cloudinary = require("cloudinary").v2;
const logger = require("../utils/logger");
const { fileTypeFromBuffer } = require("file-type");

// Allowed MIME types for product images
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/tiff",
  "image/gif",
]);

// Maximum image file size (10MB)
const MAX_FILE_SIZE = 10 * 1024 * 1024;

class StorageService {
  /**
   * Validate image buffer for type and size.
   * Throws ErrorHandler on rejection.
   * @param {Buffer} buffer - Image file buffer
   * @returns {Promise<string>} MIME type
   */
  async _validateImage(buffer) {
    if (!Buffer.isBuffer(buffer)) {
      throw new Error(`Invalid image: not a buffer`);
    }
    if (buffer.length > MAX_FILE_SIZE) {
      throw new Error(`Image too large: max ${MAX_FILE_SIZE / 1024 / 1024}MB allowed`);
    }
    const type = await fileTypeFromBuffer(buffer);
    if (!type || !ALLOWED_IMAGE_TYPES.has(type.mime)) {
      throw new Error(
        `Invalid image type: only ${Array.from(ALLOWED_IMAGE_TYPES).join(", ")} allowed`
      );
    }
    return type.mime;
  }

  async uploadImage(dataUri, folder, options = {}) {
    try {
      const result = await cloudinary.uploader.upload(dataUri, {
        folder,
        ...options,
      });
      return { public_id: result.public_id, url: result.secure_url };
    } catch (error) {
      logger.error(`Cloudinary upload failed [${folder}]: ${error.message}`);
      // ponytail: attach the original error as `cause` so debug logs and
      // Sentry/GlitchTip breadcrumbs keep the full chain (Cloudinary SDK
      // errors vanish otherwise).
      throw new Error("Image upload failed. Please try again.", { cause: error });
    }
  }

  async uploadMany(dataUris, folder, options = {}) {
    return Promise.all(dataUris.map((uri) => this.uploadImage(uri, folder, options)));
  }

  async destroyImage(publicId) {
    try {
      await cloudinary.uploader.destroy(publicId);
    } catch (error) {
      logger.warn(`Cloudinary destroy failed [${publicId}]: ${error.message}`);
    }
  }

  async destroyMany(images) {
    return Promise.all(images.map((img) => this.destroyImage(img.public_id)));
  }

  async uploadAvatar(dataUri) {
    return this.uploadImage(dataUri, "avatars", { width: 200, crop: "scale" });
  }

  async uploadProductImage(dataUri) {
    return this.uploadImage(dataUri, "products");
  }

  /**
   * Upload a raw Buffer (e.g. from multer MemoryStorage) to Cloudinary.
   * Cloudinary accepts Buffer directly, so no data-URI conversion needed.
   * @param {Buffer} buffer
   * @param {string} [folder]
   * @param {object} [options]
   * @returns {Promise<{public_id: string, url: string}>}
   */
  async uploadBuffer(buffer, folder, options = {}) {
    return this.uploadImage(buffer, folder, options);
  }
}

module.exports = new StorageService();
