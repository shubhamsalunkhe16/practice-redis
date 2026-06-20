# Project Setup — Why Every Choice Matters

## Package Choices Explained

### express
The de facto Node.js web framework. Minimal, flexible, huge ecosystem.
**Alternative:** Fastify (2-3x faster, built-in validation, but smaller ecosystem).
**Why Express:** You already know it. Redis is the focus, not the framework.

### ioredis
Production-grade Redis client for Node.js.
**Alternative:** `redis` (node-redis) — official Redis client, but ioredis has better
cluster support, Lua scripting API, and is required by BullMQ.
**Why ioredis:** BullMQ depends on it, better Lua scripting, battle-tested in production.

### mongoose
MongoDB ODM with schema validation, middleware, population.
**Alternative:** Native `mongodb` driver (faster, less overhead, but no schemas).
**Why Mongoose:** Schema enforcement catches bugs. We're not optimizing Mongo perf here.

### jsonwebtoken
JWT signing and verification.
**Alternative:** `jose` (newer, supports JWE encryption, ESM-first).
**Why jsonwebtoken:** Most widely used, simpler API, perfect for learning.

### bcryptjs
Password hashing with bcrypt algorithm.
**Alternative:** `argon2` (winner of Password Hashing Competition, more secure).
**Why bcryptjs:** Pure JS (no native deps), widely understood. Argon2 is technically
better but bcrypt is still perfectly secure for our purposes.

### zod
Runtime type validation and parsing.
**Alternative:** `joi` (older, bigger API), `yup` (similar to zod), `ajv` (JSON Schema).
**Why Zod:** TypeScript-first (but works great in JS too), small, composable, great errors.

### bullmq
Redis-backed job queue.
**Alternative:** `bee-queue` (simpler), `agenda` (MongoDB-backed), `bull` (predecessor).
**Why BullMQ:** Modern successor to Bull, better API, better reliability, active development.

### dotenv
Load .env files into process.env.
**Alternative:** Built-in `--env-file` flag in Node 20+.
**Why dotenv:** Works in all Node versions, explicit, widely understood.

## Docker Compose — Why?

You need Redis and MongoDB running. You have three options:

1. **Install locally** — works but pollutes your system, version management is painful
2. **Docker Compose** — isolated, reproducible, one command start/stop, version-pinned
3. **Cloud services** — overkill for learning, adds latency

**Docker Compose wins** because you can start/stop/reset everything with one command,
and everyone gets the exact same setup regardless of OS.

### Why Redis 7.x?
Redis 7 added: Redis Functions (Lua replacement), sharded Pub/Sub, ACL improvements.
We'll use Lua scripts (still the standard), but having the latest features available is good.

### Why MongoDB 7.x?
Latest stable. Uses WiredTiger engine (default since 3.2) with compression.

## Project Structure — Modular by Feature, Not by Layer

### Bad (layer-based):
```
controllers/
  authController.js
  productController.js
models/
  userModel.js
  productModel.js
routes/
  authRoutes.js
  productRoutes.js
```
Problem: To understand "auth", you open 3+ directories. Related code is scattered.

### Good (feature-based / modular):
```
modules/
  auth/
    auth.controller.js
    auth.service.js
    auth.routes.js
    auth.model.js
    auth.validation.js
  product/
    product.controller.js
    ...
```
**Why:** Everything about "auth" is in one folder. Easy to find, easy to delete,
easy to extract into a microservice later. This is how production codebases scale.

### Why separate service from controller?
- **Controller:** Handles HTTP (req/res, status codes, headers)
- **Service:** Contains business logic (can be reused from jobs, CLI, WebSocket, tests)

If your order processing job needs to call `createOrder()`, it shouldn't have to fake
an HTTP request. The service layer makes business logic HTTP-agnostic.

## Redis Connection Architecture

### One connection vs connection pool?

**For a single Node.js process:** One connection is enough. Redis is single-threaded
anyway — sending 1000 commands on 10 connections vs 1 connection makes zero difference
to Redis. The bottleneck is Redis's processing, not the TCP connection.

**When to use multiple connections:**
- Blocking commands (BRPOP, SUBSCRIBE) — these block the connection
- Cluster mode — ioredis manages multiple connections to different nodes
- Subscriber pattern — one connection for Pub/Sub, one for regular commands

We'll create 2 connections:
1. `redis` — for regular commands (GET, SET, etc.)
2. `redisSub` — for Pub/Sub subscriptions (SUBSCRIBE blocks the connection)

## Environment Variables — What Each One Does

```env
PORT=3000                    # Express server port
NODE_ENV=development         # Affects error handling, logging verbosity

MONGODB_URI=mongodb://...    # Mongoose connection string
REDIS_URL=redis://...        # ioredis connection string

JWT_SECRET=your-secret       # HMAC key for signing JWTs
JWT_EXPIRES_IN=1h            # Token expiry (short = more secure, more refresh)
JWT_REFRESH_EXPIRES_IN=7d    # Refresh token expiry

RATE_LIMIT_WINDOW_MS=60000   # Rate limit window (1 minute)
RATE_LIMIT_MAX=100           # Max requests per window
```
