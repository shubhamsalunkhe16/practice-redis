const authService = require("./auth.service");
const { registerSchema, loginSchema } = require("./auth.validation");
const { sendSuccess, sendError } = require("../../utils/response");

/**
 * CONTROLLER PATTERN — Thin controllers, thick services
 *
 * Controller responsibilities:
 * 1. Parse & validate request (Zod)
 * 2. Call service method
 * 3. Format & send response
 *
 * That's it. No business logic here. If you find yourself writing
 * if/else chains in a controller, move it to the service.
 *
 * WHY?
 * If you later need to register a user from a CLI tool, admin panel,
 * or job queue, you just call authService.register() — no HTTP needed.
 */

const register = async (req, res) => {
  try {
    // Zod parse — validates AND strips unknown fields
    const data = registerSchema.parse(req.body);

    const result = await authService.register(data);

    // 201 Created — the standard status code for successful resource creation
    // (not 200 OK, which means "request succeeded but nothing was created")
    sendSuccess(
      res,
      {
        user: result.user,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      },
      201
    );
  } catch (error) {
    // Zod validation errors have a .issues array
    if (error.name === "ZodError") {
      return sendError(res, "Validation failed", 400, error.issues);
    }
    return sendError(
      res,
      error.message,
      error.statusCode || 500
    );
  }
};

const login = async (req, res) => {
  try {
    const data = loginSchema.parse(req.body);

    // Pass client IP for rate limiting
    // req.ip works behind proxies if you set app.set('trust proxy', true)
    const result = await authService.login({
      ...data,
      ip: req.ip,
    });

    sendSuccess(res, {
      user: result.user,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });
  } catch (error) {
    if (error.name === "ZodError") {
      return sendError(res, "Validation failed", 400, error.issues);
    }
    return sendError(
      res,
      error.message,
      error.statusCode || 500
    );
  }
};

const logout = async (req, res) => {
  try {
    await authService.logout({
      jti: req.user.jti,
      exp: req.user.exp,
      userId: req.user.userId,
      sessionId: req.user.sessionId,
    });

    sendSuccess(res, { message: "Logged out successfully" });
  } catch (error) {
    return sendError(res, error.message, error.statusCode || 500);
  }
};

const logoutAll = async (req, res) => {
  try {
    const result = await authService.logoutAll(req.user.userId);
    sendSuccess(res, {
      message: "All sessions revoked",
      ...result,
    });
  } catch (error) {
    return sendError(res, error.message, error.statusCode || 500);
  }
};

const getActiveSessions = async (req, res) => {
  try {
    const sessions = await authService.getActiveSessions(req.user.userId);
    sendSuccess(res, { sessions, count: sessions.length });
  } catch (error) {
    return sendError(res, error.message, error.statusCode || 500);
  }
};

const refreshToken = async (req, res) => {
  try {
    const { refreshToken: token } = req.body;
    if (!token) {
      return sendError(res, "Refresh token is required", 400);
    }

    const result = await authService.refreshAccessToken(token);
    sendSuccess(res, { accessToken: result.accessToken });
  } catch (error) {
    return sendError(res, error.message, error.statusCode || 500);
  }
};

/**
 * GET CURRENT USER — /api/auth/me
 *
 * WHY this endpoint?
 * After page refresh, the frontend needs to verify its stored token is still valid
 * and get fresh user data. This endpoint does both — if the token is invalid,
 * the auth middleware rejects it before we even get here.
 */
const getMe = async (req, res) => {
  try {
    const User = require("./auth.model");
    const user = await User.findById(req.user.userId);
    if (!user) {
      return sendError(res, "User not found", 404);
    }
    sendSuccess(res, { user });
  } catch (error) {
    return sendError(res, error.message, 500);
  }
};

module.exports = {
  register,
  login,
  logout,
  logoutAll,
  getActiveSessions,
  refreshToken,
  getMe,
};
