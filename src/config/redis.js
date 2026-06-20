const Redis = require("ioredis");
const env = require("./env");

/**
 * REDIS CONNECTION ARCHITECTURE
 * =============================
 *
 * We create TWO Redis connections:
 *
 * 1. `redis` (default) — for regular commands (GET, SET, HSET, ZADD, etc.)
 *    This is your workhorse connection. All cache reads, writes, counters, etc.
 *
 * 2. `redisSub` — dedicated connection for Pub/Sub SUBSCRIBE commands
 *
 * WHY two connections?
 * When you call SUBSCRIBE on a connection, that connection enters "subscriber mode".
 * In subscriber mode, the ONLY commands allowed are:
 *   SUBSCRIBE, UNSUBSCRIBE, PSUBSCRIBE, PUNSUBSCRIBE, PING, QUIT
 *
 * If you try to do SET/GET on a subscriber connection, Redis will reject it with:
 *   "ERR only (P|S)SUBSCRIBE / (P|S)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context"
 *
 * So you MUST have a separate connection for subscriptions.
 *
 *
 * ioredis CONNECTION OPTIONS EXPLAINED
 * =====================================
 *
 * maxRetriesPerRequest: null
 *   Default is 20. When a command fails, ioredis retries it up to this many times.
 *   BullMQ REQUIRES this to be null (infinite retries) because job processing
 *   must survive temporary Redis outages without throwing errors.
 *   Without this, BullMQ throws: "Error: Max retries per request limit reached"
 *
 * enableReadyCheck: true (default)
 *   Before marking the connection as "ready", ioredis sends an INFO command to verify
 *   Redis is fully loaded (not still loading RDB/AOF from disk). This prevents sending
 *   commands to a Redis that isn't ready to serve them.
 *
 * retryStrategy(times):
 *   Called when the connection drops. Returns the delay in ms before the next retry.
 *   Our strategy: min(times * 50, 2000) — starts at 50ms, caps at 2 seconds.
 *   Returning null would stop retrying (bad — we always want to reconnect).
 *
 *
 * ALTERNATIVE: Connection Pool
 * ============================
 * ioredis doesn't have a built-in connection pool for standalone mode because
 * it's unnecessary — Redis is single-threaded, so multiple connections don't
 * give you parallelism on the Redis side. One connection can handle ~100K ops/sec.
 *
 * In Cluster mode, ioredis automatically creates connections to each node.
 */

const createRedisClient = (name = "default") => {
  const client = new Redis(env.redisUrl, {
    maxRetriesPerRequest: null,
    retryStrategy(times) {
      const delay = Math.min(times * 50, 2000);
      console.log(
        `Redis [${name}]: reconnecting in ${delay}ms (attempt ${times})`
      );
      return delay;
    },
    // lazyConnect: false (default) — connects immediately on creation
    // If true, you'd need to call client.connect() manually
  });

  client.on("connect", () => {
    console.log(`✅ Redis [${name}] connected`);
  });

  client.on("error", (err) => {
    console.error(`❌ Redis [${name}] error:`, err.message);
  });

  client.on("close", () => {
    console.warn(`Redis [${name}] connection closed`);
  });

  return client;
};

// Main connection — for all regular commands
const redis = createRedisClient("main");

// Subscriber connection — dedicated for Pub/Sub
const redisSub = createRedisClient("subscriber");

module.exports = { redis, redisSub, createRedisClient };
