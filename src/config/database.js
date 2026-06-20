const mongoose = require("mongoose");
const env = require("./env");

/**
 * WHY these mongoose options?
 *
 * Mongoose 7+ uses the Node.js driver's connection management by default,
 * which handles connection pooling, retries, and topology monitoring.
 *
 * Key connection events we listen for:
 * - connected: initial connection succeeded
 * - error: something went wrong (network, auth, etc.)
 * - disconnected: lost connection (mongoose auto-reconnects by default)
 *
 * PRODUCTION TIP: In a real app, you'd also configure:
 * - maxPoolSize (default 100) — how many concurrent MongoDB connections
 * - serverSelectionTimeoutMS — how long to wait for a server before erroring
 * - heartbeatFrequencyMS — how often to check server health
 */

const connectMongoDB = async () => {
  try {
    await mongoose.connect(env.mongodbUri);
    console.log("✅ MongoDB connected");
  } catch (error) {
    console.error("❌ MongoDB connection error:", error.message);
    process.exit(1);
  }

  mongoose.connection.on("error", (err) => {
    console.error("MongoDB error:", err.message);
  });

  mongoose.connection.on("disconnected", () => {
    console.warn("MongoDB disconnected. Attempting reconnect...");
  });
};

module.exports = { connectMongoDB };
