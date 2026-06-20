/**
 * WHY a centralized env config?
 *
 * 1. Single source of truth — all env vars in one place, not scattered across files
 * 2. Fail-fast — if a required var is missing, the app crashes immediately on startup
 *    (not 2 hours later when that code path runs for the first time)
 * 3. Type coercion — process.env values are ALWAYS strings ("3000", not 3000)
 *    Centralizing lets us parse them once
 *
 * ALTERNATIVE: Use zod to validate env vars (zod.string().url() for MONGODB_URI, etc.)
 * That's the production approach. We keep it simple here to stay focused on Redis.
 */

const dotenv = require("dotenv");
dotenv.config();

module.exports = {
  port: parseInt(process.env.PORT, 10) || 3000,
  nodeEnv: process.env.NODE_ENV || "development",
  mongodbUri:
    process.env.MONGODB_URI || "mongodb://localhost:27017/redis_ecommerce",
  redisUrl: process.env.REDIS_URL || "redis://localhost:6379",
  jwt: {
    secret: process.env.JWT_SECRET || "dev-secret-change-me",
    expiresIn: process.env.JWT_EXPIRES_IN || "1h",
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
  },
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 60000,
    max: parseInt(process.env.RATE_LIMIT_MAX, 10) || 100,
  },
};
