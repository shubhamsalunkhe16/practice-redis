const { Router } = require("express");
const authController = require("./auth.controller");
const { authenticate } = require("../../middleware/auth");

/**
 * AUTH ROUTES
 *
 * Route design follows REST conventions:
 * - POST for creating resources (register, login, logout create/modify state)
 * - GET for reading resources (me, sessions)
 *
 * WHY POST for login/logout (not GET)?
 * 1. GET requests should be idempotent (no side effects)
 * 2. GET parameters appear in URLs → logged in server logs, browser history
 * 3. Login sends credentials → must be in request body (POST), not URL params
 *
 * WHY separate /logout and /logout-all?
 * /logout → revoke current session only (single device)
 * /logout-all → revoke ALL sessions (all devices, panic button)
 */

const router = Router();

// Public routes (no auth required)
router.post("/register", authController.register);
router.post("/login", authController.login);
router.post("/refresh", authController.refreshToken);

// Protected routes (auth required)
router.get("/me", authenticate, authController.getMe);
router.post("/logout", authenticate, authController.logout);
router.post("/logout-all", authenticate, authController.logoutAll);
router.get("/sessions", authenticate, authController.getActiveSessions);

module.exports = router;
