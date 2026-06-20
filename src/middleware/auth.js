const jwt = require("jsonwebtoken");
const env = require("../config/env");
const { isTokenBlacklisted } = require("../modules/auth/auth.service");
const { sendError } = require("../utils/response");

/**
 * AUTH MIDDLEWARE — Runs on EVERY protected request
 *
 * This is the most performance-critical piece of auth because it runs
 * on every single API call. Here's the flow:
 *
 * 1. Extract token from "Authorization: Bearer <token>" header
 * 2. Verify JWT signature (CPU-bound, ~0.5ms)
 * 3. Check Redis blacklist (network I/O, ~0.1ms)
 * 4. Attach user data to req.user
 *
 * Total overhead: ~0.6ms per request. Negligible.
 *
 * WHY check blacklist AFTER signature verification?
 * If the signature is invalid, the token is fake — no need to check Redis.
 * This saves a Redis round trip on forged tokens (common in attacks).
 *
 * WHY "Bearer" scheme?
 * It's the OAuth 2.0 standard (RFC 6750). All modern APIs use it.
 * The word "Bearer" means "whoever bears (carries) this token gets access".
 * Alternative schemes: Basic (username:password), Digest (challenge-response).
 */

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return sendError(res, "No token provided", 401);
    }

    // Split "Bearer eyJhbGci..." → ["Bearer", "eyJhbGci..."]
    const token = authHeader.split(" ")[1];

    // Step 1: Verify JWT signature and expiry
    let decoded;
    try {
      decoded = jwt.verify(token, env.jwt.secret);
    } catch (err) {
      if (err.name === "TokenExpiredError") {
        return sendError(res, "Token expired", 401);
      }
      return sendError(res, "Invalid token", 401);
    }

    // Step 2: Check Redis blacklist
    //
    // THIS IS THE KEY REDIS OPERATION
    //
    // Without Redis: you can't invalidate JWTs (they're valid until expiry)
    // With Redis: one EXISTS check (~0.1ms) gives you full revocation capability
    //
    // EXISTS token:blacklist:{jti} → 1 (revoked) or 0 (valid)
    //
    if (decoded.jti) {
      const blacklisted = await isTokenBlacklisted(decoded.jti);
      if (blacklisted) {
        return sendError(res, "Token has been revoked", 401);
      }
    }

    // Step 3: Attach user data to request
    req.user = {
      userId: decoded.userId,
      email: decoded.email,
      role: decoded.role,
      jti: decoded.jti,
      exp: decoded.exp,
      sessionId: decoded.sessionId,
    };

    next();
  } catch (error) {
    return sendError(res, "Authentication failed", 401);
  }
};

/**
 * ROLE-BASED ACCESS CONTROL (RBAC) middleware
 *
 * Usage: router.get('/admin', authenticate, authorize('admin'), handler)
 *
 * WHY a higher-order function (factory pattern)?
 * Express middleware must be (req, res, next). To pass parameters (allowed roles),
 * we return a function that returns the middleware.
 *
 * This pattern is everywhere in Express:
 *   express.json({ limit: '10mb' })  — returns middleware configured with options
 *   cors({ origin: '...' })          — same pattern
 */

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return sendError(res, "Authentication required", 401);
    }
    if (!roles.includes(req.user.role)) {
      return sendError(
        res,
        "Insufficient permissions",
        403 // 403 Forbidden, not 401 Unauthorized
        // 401 = "who are you?" (not authenticated)
        // 403 = "I know who you are, but you can't do this" (not authorized)
      );
    }
    next();
  };
};

module.exports = { authenticate, authorize };
