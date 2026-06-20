const express = require("express");
const env = require("./config/env");
const { connectMongoDB } = require("./config/database");
const { redis } = require("./config/redis");

const app = express();

/**
 * WHY express.json()?
 * Parses incoming JSON request bodies into req.body.
 * Without this, req.body is undefined for POST/PUT/PATCH requests.
 *
 * The { limit: '10mb' } option prevents abuse — without it, someone
 * could send a 1GB JSON payload and crash your server (OOM).
 */
app.use(express.json({ limit: "10mb" }));

/**
 * Health check endpoint — useful for:
 * 1. Docker healthcheck (is the server up?)
 * 2. Load balancer health probes
 * 3. Monitoring — quick check that Redis & MongoDB are connected
 *
 * WHY check Redis with PING?
 * PING is the cheapest possible Redis command. It returns PONG if Redis is alive.
 * It's the standard way to verify a Redis connection is healthy.
 */
app.get("/health", async (req, res) => {
  try {
    const redisStatus = await redis.ping();
    res.json({
      status: "ok",
      redis: redisStatus === "PONG" ? "connected" : "error",
      mongodb:
        require("mongoose").connection.readyState === 1
          ? "connected"
          : "disconnected",
      uptime: process.uptime(),
    });
  } catch (error) {
    res.status(503).json({ status: "error", message: error.message });
  }
});

// ─── Module Routes (we'll add these as we build each module) ──────────

app.use("/api/auth", require("./modules/auth/auth.routes"));
// app.use('/api/products', require('./modules/product/product.routes'));
// app.use('/api/cart', require('./modules/cart/cart.routes'));
// app.use('/api/orders', require('./modules/order/order.routes'));
// app.use('/api/search', require('./modules/search/search.routes'));
// app.use('/api/leaderboard', require('./modules/leaderboard/leaderboard.routes'));
// app.use('/api/analytics', require('./modules/analytics/analytics.routes'));
// app.use('/api/notifications', require('./modules/notification/notification.routes'));
// app.use('/api/geo', require('./modules/geo/geo.routes'));

/**
 * Global error handler
 *
 * WHY a global error handler?
 * Without it, unhandled errors in route handlers crash the process.
 * Express's default error handler sends the full stack trace to the client
 * (security risk in production — leaks internal paths and dependencies).
 *
 * The 4-parameter signature (err, req, res, next) tells Express this is
 * an error handler, not a regular middleware.
 */
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  const statusCode = err.statusCode || 500;
  res.status(statusCode).json({
    success: false,
    message: env.nodeEnv === "production" ? "Internal server error" : err.message,
    ...(env.nodeEnv !== "production" && { stack: err.stack }),
  });
});

/**
 * STARTUP SEQUENCE
 *
 * WHY connect to MongoDB before starting the server?
 * If MongoDB is down, there's no point accepting HTTP requests — they'll all fail.
 * Fail-fast on startup surfaces config issues immediately.
 *
 * Redis connects automatically (ioredis lazyConnect is false by default),
 * so by the time we reach here, Redis is either connected or retrying.
 */
const start = async () => {
  await connectMongoDB();

  app.listen(env.port, () => {
    console.log(`\n🚀 Server running on http://localhost:${env.port}`);
    console.log(`📊 Health check: http://localhost:${env.port}/health`);
    console.log(`\n📝 Redis learning modules will be added progressively.\n`);
  });
};

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});

module.exports = app;
