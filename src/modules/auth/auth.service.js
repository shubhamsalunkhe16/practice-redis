const jwt = require("jsonwebtoken");
const { v4: uuidv4 } = require("uuid");
const User = require("./auth.model");
const { redis } = require("../../config/redis");
const env = require("../../config/env");

/**
 * ═══════════════════════════════════════════════════════════════════
 * AUTH SERVICE — Business logic, separated from HTTP concerns
 * ═══════════════════════════════════════════════════════════════════
 *
 * WHY separate service from controller?
 *
 * Controller handles: req, res, status codes, headers (HTTP stuff)
 * Service handles: business logic, database calls, Redis operations
 *
 * Benefits:
 * 1. Testable — test business logic without faking HTTP requests
 * 2. Reusable — call from controllers, job workers, CLI tools, WebSocket handlers
 * 3. Clean — controller is thin (validate → call service → send response)
 */

// ─── REDIS KEY HELPERS ──────────────────────────────────────────────
//
// WHY helper functions for key names?
// 1. Consistency — typo in a key name means data goes to wrong place silently
// 2. Searchability — grep for "KEYS.session" to find all session-related code
// 3. Documentation — the key structure is self-documenting
//
const KEYS = {
  session: (sessionId) => `session:${sessionId}`,
  userSessions: (userId) => `user:${userId}:sessions`,
  blacklist: (jti) => `token:blacklist:${jti}`,
  loginAttempts: (ip) => `login_attempts:${ip}`,
  otp: (identifier) => `otp:${identifier}`,
};

// ─── TTL CONSTANTS (seconds) ────────────────────────────────────────
const TTL = {
  ACCESS_TOKEN: 60 * 60, // 1 hour
  REFRESH_TOKEN: 7 * 24 * 60 * 60, // 7 days
  SESSION: 7 * 24 * 60 * 60, // 7 days (matches refresh token)
  LOGIN_ATTEMPTS: 15 * 60, // 15 minutes
  OTP: 5 * 60, // 5 minutes
};

const MAX_LOGIN_ATTEMPTS = 5;

// ─── TOKEN GENERATION ───────────────────────────────────────────────

/**
 * Generate JWT access token
 *
 * WHY include jti (JWT ID)?
 * The jti is a unique identifier for this specific token. Without it, to
 * blacklist a token on logout, you'd need to store the entire 200+ character
 * token string. With jti, you store just a 36-character UUID.
 *
 * WHY include role in the token?
 * So the auth middleware can do role-based access control without a DB query.
 * The middleware just reads req.user.role from the decoded token.
 *
 * SECURITY NOTE: Don't put sensitive data in JWTs — they're base64-encoded,
 * NOT encrypted. Anyone can decode and read the payload.
 */
const generateAccessToken = (user) => {
  const jti = uuidv4();
  const token = jwt.sign(
    {
      userId: user._id,
      email: user.email,
      role: user.role,
      jti,
    },
    env.jwt.secret,
    { expiresIn: env.jwt.expiresIn }
  );
  return { token, jti };
};

const generateRefreshToken = (user, sessionId) => {
  return jwt.sign(
    {
      userId: user._id,
      sessionId,
      type: "refresh",
    },
    env.jwt.secret,
    { expiresIn: env.jwt.refreshExpiresIn }
  );
};

// ═══════════════════════════════════════════════════════════════════
// REGISTER
// ═══════════════════════════════════════════════════════════════════

const register = async ({ name, email, password }) => {
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    const error = new Error("Email already registered");
    error.statusCode = 409;
    throw error;
  }

  const user = await User.create({ name, email, password });

  // Create session in Redis
  const { accessToken, refreshToken, sessionId } =
    await createSession(user);

  return {
    user,
    accessToken,
    refreshToken,
    sessionId,
  };
};

// ═══════════════════════════════════════════════════════════════════
// LOGIN — with Redis-based brute force protection
// ═══════════════════════════════════════════════════════════════════

/**
 * LOGIN FLOW — Redis operations explained:
 *
 * 1. INCR login_attempts:{ip}
 *    Redis INCR is ATOMIC — even with 1000 concurrent requests from the same IP,
 *    the counter is accurate. No race conditions possible.
 *    If the key doesn't exist, INCR creates it with value 1.
 *
 * 2. EXPIRE login_attempts:{ip} 900
 *    Set TTL to 15 minutes. After 15 min of no failed attempts, the counter resets.
 *    WHY EXPIRE after INCR (not SETEX)?
 *    Because SETEX would reset the TTL on every failed attempt. We want the window
 *    to start from the FIRST failed attempt, not the latest one.
 *    So we only set EXPIRE when counter == 1 (first attempt).
 *
 * 3. On successful login: DEL login_attempts:{ip}
 *    Reset the counter — successful login proves the user is legitimate.
 */

const login = async ({ email, password, ip }) => {
  // Step 1: Check if IP is locked out
  const attemptsKey = KEYS.loginAttempts(ip);
  const attempts = await redis.get(attemptsKey);

  if (attempts && parseInt(attempts) >= MAX_LOGIN_ATTEMPTS) {
    const ttl = await redis.ttl(attemptsKey);
    const error = new Error(
      `Too many login attempts. Try again in ${Math.ceil(ttl / 60)} minutes.`
    );
    error.statusCode = 429;
    throw error;
  }

  // Step 2: Find user and verify password
  // .select('+password') overrides the `select: false` in the schema
  const user = await User.findOne({ email }).select("+password");

  if (!user || !(await user.comparePassword(password))) {
    // Step 3: Increment failed attempt counter
    //
    // REDIS DEEP DIVE — The INCR + EXPIRE pattern:
    //
    //   INCR login_attempts:192.168.1.1    → 1 (first attempt)
    //   EXPIRE login_attempts:192.168.1.1 900  → set 15-min TTL
    //
    //   ... 5 minutes later, another failed attempt ...
    //
    //   INCR login_attempts:192.168.1.1    → 2 (TTL continues from first attempt)
    //   (no EXPIRE — TTL already set)
    //
    // WHY check pipeline result for INCR == 1?
    // We only set EXPIRE on the first attempt. If we set it every time,
    // an attacker could keep the window sliding forever by continuously
    // failing just under the limit.
    //
    const newAttempts = await redis.incr(attemptsKey);
    if (newAttempts === 1) {
      // First failed attempt — start the 15-minute window
      await redis.expire(attemptsKey, TTL.LOGIN_ATTEMPTS);
    }

    const error = new Error("Invalid email or password");
    error.statusCode = 401;
    throw error;
  }

  // Step 4: Successful login — clear attempt counter
  //
  // DEL is idempotent — if the key doesn't exist, it's a no-op.
  // No need to check if it exists first.
  //
  await redis.del(attemptsKey);

  // Step 5: Create session
  const { accessToken, refreshToken, sessionId } =
    await createSession(user);

  return { user, accessToken, refreshToken, sessionId };
};

// ═══════════════════════════════════════════════════════════════════
// SESSION MANAGEMENT — The core Redis operations
// ═══════════════════════════════════════════════════════════════════

/**
 * CREATE SESSION — Multiple Redis operations
 *
 * We store two things:
 *
 * 1. Session data (String):
 *    SET session:{id} {JSON} EX 604800
 *    Contains user info, creation time, device info.
 *    TTL = 7 days (matches refresh token lifetime).
 *
 * 2. Session ID in user's session set (Set):
 *    SADD user:{userId}:sessions {sessionId}
 *    Allows us to list all active sessions for a user.
 *    Useful for "logout from all devices" or "view active sessions".
 *
 * WHY a Set for user sessions?
 * - SADD is O(1) — adding a session is instant
 * - SREM is O(1) — removing a session (logout) is instant
 * - SMEMBERS is O(n) — listing all sessions is fast (n = number of sessions, usually <10)
 * - SCARD is O(1) — counting active sessions is instant
 * - Sets prevent duplicates — same session ID can't appear twice
 *
 * ALTERNATIVE: Use a List (LPUSH)?
 * No — removing a specific session from a List is O(n) (LREM scans the list).
 * Sets give O(1) removal.
 *
 * ALTERNATIVE: Store everything in one Hash?
 * HSET user:{userId} session:{id} {JSON}
 * Works, but you can't set per-field TTL on hashes. The whole hash shares one TTL.
 * With separate keys, each session expires independently.
 */

const createSession = async (user) => {
  const sessionId = uuidv4();

  const sessionData = {
    userId: user._id.toString(),
    email: user.email,
    role: user.role,
    name: user.name,
    createdAt: new Date().toISOString(),
  };

  // Store session data with TTL
  await redis.set(
    KEYS.session(sessionId),
    JSON.stringify(sessionData),
    "EX",
    TTL.SESSION
  );

  // Add session ID to user's session set
  await redis.sadd(KEYS.userSessions(user._id.toString()), sessionId);

  // Generate tokens
  const { token: accessToken, jti } = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user, sessionId);

  return { accessToken, refreshToken, sessionId, jti };
};

// ═══════════════════════════════════════════════════════════════════
// LOGOUT — Token blacklisting
// ═══════════════════════════════════════════════════════════════════

/**
 * LOGOUT — Blacklist the access token + destroy session
 *
 * REDIS OPERATIONS:
 *
 * 1. SET token:blacklist:{jti} 1 EX {remaining_ttl}
 *    Blacklist the JWT ID so it can't be reused.
 *    TTL = time remaining on the token. No point storing it longer.
 *
 *    WHY match TTL to token expiry?
 *    After the JWT expires, nobody can use it anyway (signature check fails).
 *    Storing blacklist entries forever wastes memory.
 *    If JWT expires in 1 hour and user logs out after 20 min, we store
 *    the blacklist entry for 40 min (remaining time).
 *
 * 2. DEL session:{sessionId}
 *    Delete the session data.
 *
 * 3. SREM user:{userId}:sessions {sessionId}
 *    Remove this session from the user's session set.
 *
 * ALTERNATIVE: Use SADD token:blacklist {jti} (Set) instead of SET?
 * Both work. SET with per-key TTL is cleaner because each entry expires
 * independently. With a Set, you'd need a cleanup job to remove expired entries.
 */

const logout = async ({ jti, exp, userId, sessionId }) => {
  // Calculate remaining TTL for the blacklist entry
  const now = Math.floor(Date.now() / 1000);
  const remainingTtl = exp - now;

  if (remainingTtl > 0) {
    // Blacklist the token (SET is simpler than SADD for per-key TTL)
    await redis.set(KEYS.blacklist(jti), "1", "EX", remainingTtl);
  }

  // Destroy session
  if (sessionId) {
    await redis.del(KEYS.session(sessionId));
    await redis.srem(KEYS.userSessions(userId), sessionId);
  }
};

// ═══════════════════════════════════════════════════════════════════
// LOGOUT ALL — Revoke all sessions for a user
// ═══════════════════════════════════════════════════════════════════

/**
 * LOGOUT ALL DEVICES
 *
 * REDIS OPERATIONS:
 *
 * 1. SMEMBERS user:{userId}:sessions → get all session IDs
 * 2. DEL session:{id1} session:{id2} ... → delete all session data
 *    DEL can take multiple keys — more efficient than DEL-in-a-loop
 * 3. DEL user:{userId}:sessions → delete the session set itself
 *
 * NOTE: We can't blacklist all access tokens here because we don't store
 * the JTIs. To truly revoke all tokens, you'd need a "user:{userId}:token_version"
 * counter and check it in the auth middleware. But that adds a Redis call to
 * EVERY request, which is the tradeoff.
 *
 * For our purposes, destroying all sessions means refresh tokens can't be
 * used to get new access tokens. Existing access tokens expire naturally (1h max).
 */

const logoutAll = async (userId) => {
  const sessionIds = await redis.smembers(KEYS.userSessions(userId));

  if (sessionIds.length > 0) {
    // DEL with multiple keys — one command, one round trip
    // Much faster than: for each sessionId → DEL
    const sessionKeys = sessionIds.map((id) => KEYS.session(id));
    await redis.del(...sessionKeys);
  }

  // Delete the session set
  await redis.del(KEYS.userSessions(userId));

  return { sessionsRevoked: sessionIds.length };
};

// ═══════════════════════════════════════════════════════════════════
// GET ACTIVE SESSIONS — List all sessions for a user
// ═══════════════════════════════════════════════════════════════════

/**
 * LIST ACTIVE SESSIONS
 *
 * REDIS OPERATIONS:
 *
 * 1. SMEMBERS user:{userId}:sessions → get all session IDs
 * 2. For each session ID: GET session:{id} → get session data
 *
 * OPTIMIZATION: Use Pipeline for step 2 (we'll cover this in the Analytics module)
 * Pipeline sends multiple commands in one network round trip.
 * Without pipeline: 10 sessions = 10 network round trips (~1ms each = 10ms)
 * With pipeline: 10 sessions = 1 network round trip (~1ms total)
 *
 * For now, we use a simple loop. The Analytics module will teach pipelining.
 */

const getActiveSessions = async (userId) => {
  const sessionIds = await redis.smembers(KEYS.userSessions(userId));

  const sessions = [];
  for (const sessionId of sessionIds) {
    const data = await redis.get(KEYS.session(sessionId));
    if (data) {
      sessions.push({ sessionId, ...JSON.parse(data) });
    } else {
      // Session expired but still in the set — clean up
      // This handles the edge case where session TTL expired
      // but the set entry wasn't removed (no linked TTL on set members)
      await redis.srem(KEYS.userSessions(userId), sessionId);
    }
  }

  return sessions;
};

// ═══════════════════════════════════════════════════════════════════
// TOKEN REFRESH
// ═══════════════════════════════════════════════════════════════════

/**
 * REFRESH TOKEN — Issue new access token using refresh token
 *
 * REDIS CHECK: Verify the session still exists.
 * If the session was deleted (logout, admin revoke), the refresh token
 * becomes useless even though its JWT signature is still valid.
 *
 * This is the "stateful layer" we add on top of stateless JWTs.
 */

const refreshAccessToken = async (refreshToken) => {
  let decoded;
  try {
    decoded = jwt.verify(refreshToken, env.jwt.secret);
  } catch (err) {
    const error = new Error("Invalid or expired refresh token");
    error.statusCode = 401;
    throw error;
  }

  if (decoded.type !== "refresh") {
    const error = new Error("Invalid token type");
    error.statusCode = 401;
    throw error;
  }

  // Check if session still exists in Redis
  const sessionData = await redis.get(KEYS.session(decoded.sessionId));
  if (!sessionData) {
    const error = new Error("Session expired or revoked");
    error.statusCode = 401;
    throw error;
  }

  const session = JSON.parse(sessionData);
  const user = {
    _id: session.userId,
    email: session.email,
    role: session.role,
  };

  const { token: accessToken, jti } = generateAccessToken(user);

  return { accessToken, jti };
};

// ═══════════════════════════════════════════════════════════════════
// CHECK BLACKLIST — Used by auth middleware
// ═══════════════════════════════════════════════════════════════════

/**
 * IS TOKEN BLACKLISTED?
 *
 * EXISTS key → 1 (exists) or 0 (doesn't exist)
 * This is O(1) and takes ~0.1ms — negligible overhead per request.
 *
 * ALTERNATIVE: SISMEMBER (if using a Set for blacklist)
 * Also O(1), but then you need manual cleanup of expired entries.
 * With separate keys and TTL, cleanup is automatic.
 */

const isTokenBlacklisted = async (jti) => {
  const exists = await redis.exists(KEYS.blacklist(jti));
  return exists === 1;
};

module.exports = {
  register,
  login,
  logout,
  logoutAll,
  getActiveSessions,
  refreshAccessToken,
  isTokenBlacklisted,
  KEYS,
};
